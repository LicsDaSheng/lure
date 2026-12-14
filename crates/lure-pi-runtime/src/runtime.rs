use crate::{RunEvent, RunEventKind, RunEventSink, RunId, RuntimeError, StopFailure};
use crate::{
    directory::DirectoryLease,
    env::SpawnEnvResolver,
    launch::PiLaunchPlan,
    reaper::{self, Cleanup, WorkerCompletion},
};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Instant,
};

#[derive(Clone)]
pub(crate) struct Events {
    run: RunId,
    sink: Arc<dyn RunEventSink>,
    stop: Arc<AtomicBool>,
}
impl Events {
    pub(crate) fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire) || self.sink.is_closed()
    }
    pub(crate) fn send(&self, kind: RunEventKind) {
        if !self.sink.send(RunEvent {
            run: self.run,
            kind,
        }) {
            self.stop.store(true, Ordering::Release);
        }
    }
}
/// Environment cache and reaper, not a session registry or lifecycle model.
pub struct PiRuntime {
    resolver: Arc<SpawnEnvResolver>,
    cleanup: mpsc::Sender<Cleanup>,
}
impl PiRuntime {
    /// Create background cleanup control, without querying environment or starting Pi.
    /// # Errors
    /// Fails if the cleanup thread cannot be created.
    pub fn new() -> Result<Self, RuntimeError> {
        Ok(Self {
            resolver: Arc::new(SpawnEnvResolver::new()),
            cleanup: reaper::start()?,
        })
    }
    /// 设置后续 Pi 子进程使用的本地 HTTP 代理；调用方应先确认所有旧进程已回收。
    pub fn set_proxy_enabled(&self, enabled: bool) {
        self.resolver.set_proxy_enabled(enabled);
    }

    /// 使用与启动 Pi 相同的登录 shell 环境解析默认项目会话目录。
    /// # Errors
    /// 项目目录不存在或无法解析用户主目录时返回错误。
    pub async fn session_storage(&self, project: &std::path::Path) -> Result<PathBuf, String> {
        let project = project.canonicalize().map_err(|error| error.to_string())?;
        crate::env::session_storage(&self.resolver.resolve().await, &project)
    }
    /// 在同一目录独占策略下启动 Pi JSONL RPC，不创建 PTY。
    /// # Errors
    /// 返回运行代次或 worker 创建失败；异步启动错误由事件报告。
    pub fn start_rpc(
        &self,
        directory: PathBuf,
        session: Option<PathBuf>,
        sink: Arc<dyn RunEventSink>,
    ) -> Result<PiRun, RuntimeError> {
        self.start(directory, Launch::Legacy(session), sink)
    }

    /// 恢复一个经过校验的既有会话，按项目与会话 ID 独占运行。
    /// # Errors
    /// 运行代次或工作线程分配失败时返回错误。启动核对失败通过事件报告。
    pub fn restore_rpc(
        &self,
        directory: PathBuf,
        target: crate::SessionTarget,
        sink: Arc<dyn RunEventSink>,
    ) -> Result<PiRun, RuntimeError> {
        self.start(directory, Launch::Restore(target), sink)
    }

    /// 为首条提交启动隔离的新会话，不把预定 ID 当作持久化凭据。
    /// # Errors
    /// 无法分配启动或工作线程时返回错误；ID 已存在等启动故障由事件报告。
    pub fn create_rpc(
        &self,
        directory: PathBuf,
        id: String,
        storage: PathBuf,
        sink: Arc<dyn RunEventSink>,
    ) -> Result<PiRun, RuntimeError> {
        self.start(directory, Launch::Fresh { id, storage }, sink)
    }

    /// 使用全局 Pi 额度扩展启动不保存历史的状态进程，调用方负责限制并发与回收。
    /// # Errors
    /// 工作线程或运行代次分配失败时返回错误；缺少扩展或启动失败由事件报告。
    pub fn start_codex_quota(
        &self,
        directory: PathBuf,
        model: String,
        sink: Arc<dyn RunEventSink>,
    ) -> Result<PiRun, RuntimeError> {
        self.start(directory, Launch::CodexQuota(model), sink)
    }

    fn start(
        &self,
        directory: PathBuf,
        launch: Launch,
        sink: Arc<dyn RunEventSink>,
    ) -> Result<PiRun, RuntimeError> {
        let run = RunId::allocate()?;
        let events = Events {
            run,
            sink,
            stop: Arc::new(AtomicBool::new(false)),
        };
        let worker_events = events.clone();
        let resolver = self.resolver.clone();
        let (commands, receiver) = mpsc::sync_channel(8);
        let worker = thread::Builder::new()
            .name(format!("lure-rpc-{run:?}"))
            .spawn(move || {
                let mut completion = WorkerCompletion {
                    result: Ok(()),
                    lease: None,
                };
                if worker_events.is_stopped() {
                    return completion;
                }
                let lease = match &launch {
                    Launch::Legacy(_) => DirectoryLease::acquire(&directory).map(Some),
                    Launch::Restore(target) => {
                        DirectoryLease::acquire_session(&directory, Some(target.id())).map(Some)
                    }
                    Launch::Fresh { id, .. } => {
                        DirectoryLease::acquire_session(&directory, Some(id)).map(Some)
                    }
                    Launch::CodexQuota(_) => Ok(None),
                };
                let lease = match lease {
                    Ok(lease) => lease,
                    Err(error) => {
                        worker_events.send(RunEventKind::StartFailed(error));
                        return completion;
                    }
                };
                let directory = lease.as_ref().map_or(directory, |lease| lease.path.clone());
                completion.lease = lease;
                let plan = match PiLaunchPlan::prepare(&directory, &resolver) {
                    Ok(plan) => plan,
                    Err(error) => {
                        worker_events.send(RunEventKind::StartFailed(error.into()));
                        return completion;
                    }
                };
                if worker_events.is_stopped() {
                    return completion;
                }
                let runtime = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(runtime) => runtime,
                    Err(error) => {
                        worker_events.send(RunEventKind::StartFailed(RuntimeError::Environment(
                            error.to_string(),
                        )));
                        return completion;
                    }
                };
                let command = match launch.into_command(plan, &directory) {
                    Ok(command) => command,
                    Err(error) => {
                        worker_events.send(RunEventKind::StartFailed(error));
                        return completion;
                    }
                };
                completion.result =
                    runtime.block_on(crate::rpc::run(command, &receiver, &worker_events));
                completion
            })
            .map_err(|error| RuntimeError::WorkerUnavailable(error.to_string()))?;
        Ok(PiRun {
            events,
            commands,
            worker: Some(worker),
            cleanup: self.cleanup.clone(),
        })
    }
}
enum Launch {
    Legacy(Option<PathBuf>),
    Restore(crate::SessionTarget),
    Fresh { id: String, storage: PathBuf },
    CodexQuota(String),
}
impl Launch {
    fn into_command(
        self,
        plan: PiLaunchPlan,
        directory: &Path,
    ) -> Result<tokio::process::Command, RuntimeError> {
        match self {
            Self::Legacy(session) => Ok(plan.rpc_command(session.as_deref())),
            Self::Restore(target) => {
                target
                    .verify(directory)
                    .map_err(|error| RuntimeError::Io(format!("原会话无法恢复：{error}")))?;
                Ok(plan.resume_command(&target))
            }
            Self::Fresh { id, storage } => {
                if crate::saved_session(directory, &storage, &id)
                    .map_err(|error| RuntimeError::Io(error.to_string()))?
                    .is_some()
                {
                    return Err(RuntimeError::Io("新会话 ID 已存在；未发送消息".into()));
                }
                Ok(plan.fresh_command(&id, &storage))
            }
            Self::CodexQuota(model) => plan
                .codex_quota_command(&model)
                .ok_or_else(|| RuntimeError::Io("Pi 订阅状态扩展不可用".into())),
        }
    }
}
pub(crate) enum Command {
    Rpc(Vec<u8>),
}
/// Owns one attempt until explicitly stopped or dropped. Stop/Drop do not wait.
pub struct PiRun {
    events: Events,
    commands: mpsc::SyncSender<Command>,
    worker: Option<thread::JoinHandle<WorkerCompletion>>,
    cleanup: mpsc::Sender<Cleanup>,
}
impl PiRun {
    #[must_use]
    pub fn id(&self) -> RunId {
        self.events.run
    }
    /// 向 RPC 通道提交 JSON 请求；仅入队，完成结果由 Rpc 事件报告。
    /// # Errors
    /// 拒绝过大的请求或已关闭的命令通道。
    #[expect(
        clippy::needless_pass_by_value,
        reason = "保留原有运行时 API，入队前释放原始记录"
    )]
    pub fn send_rpc(&mut self, record: serde_json::Value) -> Result<(), RuntimeError> {
        if self.events.is_stopped() {
            return Err(RuntimeError::CommandChannelClosed);
        }
        let mut bytes = serde_json::to_vec(&record).map_err(|e| RuntimeError::Io(e.to_string()))?;
        if bytes.len() > 1024 * 1024 {
            return Err(RuntimeError::Io("RPC 请求超过 1 MiB".into()));
        }
        bytes.push(b'\n');
        self.commands
            .try_send(Command::Rpc(bytes))
            .map_err(|error| match error {
                mpsc::TrySendError::Full(_) => {
                    RuntimeError::Io("Pi 请求队列已满，请稍后重试".into())
                }
                mpsc::TrySendError::Disconnected(_) => RuntimeError::CommandChannelClosed,
            })
    }
    /// Idempotent independent stop signal and transfer of worker ownership to the reaper.
    pub fn request_stop(&mut self) {
        let started = Instant::now();
        self.events.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take()
            && self
                .cleanup
                .send(Cleanup {
                    worker,
                    events: self.events.clone(),
                    started,
                    timed_out: false,
                })
                .is_err()
        {
            // Dropping a detached JoinHandle never releases its conservative lease.
            self.events
                .send(RunEventKind::StopFailed(StopFailure::CleanupUnconfirmed(
                    RuntimeError::WorkerUnavailable("回收任务不可用".into()),
                )));
        }
    }
}
impl Drop for PiRun {
    fn drop(&mut self) {
        self.request_stop();
    }
}

#[cfg(test)]
pub(crate) mod tests;
