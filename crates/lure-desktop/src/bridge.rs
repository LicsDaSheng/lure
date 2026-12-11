//! 桌面进程注册表与 IPC；正文由 Pi RPC 提供。
#[cfg(test)]
use crate::{
    chat_protocol::{ChatCommand, ChatEvent},
    chat_sessions::ChatControl,
};
use lure_pi_runtime::PiRuntime;
#[cfg(test)]
use lure_pi_runtime::{PiRun, RunEvent, RunEventKind, RunEventSink};
use serde::Serialize;
#[cfg(test)]
use std::{
    collections::HashMap,
    sync::{Arc, Condvar, Mutex, mpsc},
    time::Duration,
};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
#[cfg(test)]
use tauri::ipc::Channel;

#[derive(Debug, thiserror::Error)]
pub enum BridgeError {
    #[error("{0}")]
    Runtime(#[from] lure_pi_runtime::RuntimeError),
    #[error("{0}")]
    Invalid(String),
    #[error("桌面会话锁不可用")]
    Poisoned,
}
impl Serialize for BridgeError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}
#[cfg(test)]
type Completion = Arc<(Mutex<bool>, Condvar)>;
#[cfg(test)]
struct Sink {
    sender: mpsc::Sender<RunEvent>,
    closed: Arc<AtomicBool>,
    completion: Completion,
}
#[cfg(test)]
impl RunEventSink for Sink {
    fn send(&self, event: RunEvent) -> bool {
        if matches!(event.kind, RunEventKind::Cleaned)
            && let Ok(mut done) = self.completion.0.lock()
        {
            *done = true;
            self.completion.1.notify_all();
        }
        self.sender.send(event).is_ok() && !self.is_closed()
    }
    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}
#[cfg(test)]
struct Session {
    run: PiRun,
    directory: PathBuf,
    completion: Completion,
    control: Arc<ChatControl>,
}
pub struct Desktop {
    pub(crate) runtime: PiRuntime,
    pub(crate) managed: crate::managed_chat::ManagedChats,
    #[cfg(test)]
    sessions: Mutex<HashMap<String, Session>>,
    closing: AtomicBool,
}
impl Desktop {
    pub(crate) async fn session_storage(
        &self,
        project: &std::path::Path,
    ) -> Result<PathBuf, String> {
        self.runtime.session_storage(project).await
    }

    pub fn new() -> Result<Self, BridgeError> {
        Ok(Self {
            runtime: PiRuntime::new()?,
            managed: crate::managed_chat::ManagedChats::new()?,
            #[cfg(test)]
            sessions: Mutex::default(),
            closing: AtomicBool::new(false),
        })
    }
    #[cfg(test)]
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, Session>>, BridgeError> {
        self.sessions.lock().map_err(|_| BridgeError::Poisoned)
    }
    /// 仅在全部旧进程回收后修改代理，避免新旧连接使用不同设置。
    pub fn set_proxy_enabled(&self, enabled: bool) -> Result<(), BridgeError> {
        #[cfg(test)]
        if !self.lock()?.is_empty() {
            return Err(BridgeError::Invalid("请先等待所有 Pi 进程回收".into()));
        }
        if self.closing.load(Ordering::Acquire) {
            return Err(BridgeError::Invalid("请先等待所有 Pi 进程回收".into()));
        }
        self.managed.apply_proxy(&self.runtime, enabled)?;
        Ok(())
    }
    #[cfg(test)]
    pub(crate) fn start_chat(
        &self,
        id: String,
        directory: &std::path::Path,
        channel: Channel<ChatEvent>,
    ) -> Result<(), BridgeError> {
        if id.is_empty() || id.len() > 128 {
            return Err(BridgeError::Invalid("会话标识无效".into()));
        }
        let directory = directory
            .canonicalize()
            .map_err(|error| BridgeError::Invalid(error.to_string()))?;
        if !directory.is_dir() {
            return Err(BridgeError::Invalid("工作目录不是文件夹".into()));
        }
        let mut sessions = self.lock()?;
        if self.closing.load(Ordering::Acquire) {
            return Err(BridgeError::Invalid("窗口正在关闭".into()));
        }
        if sessions.contains_key(&id)
            || sessions
                .values()
                .any(|session| session.directory == directory)
        {
            return Err(BridgeError::Invalid("该项目已有工作区，请先关闭".into()));
        }
        let (sender, receiver) = mpsc::channel::<RunEvent>();
        let completion = Arc::new((Mutex::new(false), Condvar::new()));
        let closed = Arc::new(AtomicBool::new(false));
        let forwarding_closed = closed.clone();
        let control = Arc::new(ChatControl::default());
        let event_control = control.clone();
        std::thread::Builder::new()
            .name("lure-ipc".into())
            .spawn(move || {
                while let Ok(event) = receiver.recv() {
                    let cleaned = matches!(event.kind, RunEventKind::Cleaned);
                    if !send_event(&channel, event.kind, &event_control) || cleaned {
                        break;
                    }
                }
                forwarding_closed.store(true, Ordering::Release);
            })
            .map_err(|error| BridgeError::Invalid(error.to_string()))?;
        let sink = Arc::new(Sink {
            sender,
            closed,
            completion: completion.clone(),
        });
        let run = self.runtime.start_rpc(directory.clone(), None, sink)?;
        sessions.insert(
            id,
            Session {
                run,
                directory,
                completion,
                control,
            },
        );
        Ok(())
    }
    #[cfg(test)]
    pub(crate) fn send_chat(&self, id: &str, command: ChatCommand) -> Result<(), BridgeError> {
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| BridgeError::Invalid("会话已关闭".into()))?;
        if !matches!(command, ChatCommand::ExtensionUiResponse { .. })
            && (session.control.changing.load(Ordering::Acquire)
                || session.control.blocked.load(Ordering::Acquire))
        {
            return Err(BridgeError::Invalid(
                "会话正在切换或尚未恢复，暂时不能发送请求".into(),
            ));
        }
        let record = command.into_record()?;
        if record["id"]
            .as_str()
            .is_some_and(|id| id.starts_with("lure-session:"))
        {
            return Err(BridgeError::Invalid("保留的请求标识".into()));
        }
        session.run.send_rpc(record)?;
        Ok(())
    }
    #[cfg(test)]
    pub(crate) fn chat_control(
        &self,
        id: &str,
    ) -> Result<(Arc<ChatControl>, PathBuf), BridgeError> {
        let sessions = self.lock()?;
        let session = sessions
            .get(id)
            .ok_or_else(|| BridgeError::Invalid("对话进程已关闭".into()))?;
        Ok((session.control.clone(), session.directory.clone()))
    }
    #[cfg(test)]
    pub(crate) fn send_session_rpc(
        &self,
        id: &str,
        record: serde_json::Value,
    ) -> Result<(), BridgeError> {
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| BridgeError::Invalid("对话进程已关闭".into()))?;
        session.run.send_rpc(record)?;
        Ok(())
    }
    #[cfg(test)]
    pub fn stop(&self, id: &str) -> Result<(), BridgeError> {
        let completion = {
            let mut sessions = self.lock()?;
            let Some(session) = sessions.get_mut(id) else {
                return Ok(());
            };
            session.control.cancelled.store(true, Ordering::Release);
            session.run.request_stop();
            session.completion.clone()
        };
        wait_for_cleanup(&completion)?;
        self.lock()?.remove(id);
        Ok(())
    }
    pub fn begin_close(&self) -> bool {
        !self.closing.swap(true, Ordering::AcqRel)
    }
    pub fn resume(&self) {
        self.closing.store(false, Ordering::Release);
        self.managed.resume();
    }
    pub fn shutdown(&self) -> Result<(), BridgeError> {
        self.closing.store(true, Ordering::Release);
        self.managed.close(None, None)?;
        #[cfg(test)]
        {
            let ids = {
                let mut sessions = self.lock()?;
                for session in sessions.values_mut() {
                    session.control.cancelled.store(true, Ordering::Release);
                    session.run.request_stop();
                }
                sessions.keys().cloned().collect::<Vec<_>>()
            };
            for id in ids {
                self.stop(&id)?;
            }
        }
        Ok(())
    }
}
#[cfg(test)]
fn send_event(channel: &Channel<ChatEvent>, event: RunEventKind, control: &ChatControl) -> bool {
    let event = match event {
        RunEventKind::Started => ChatEvent::Started,
        RunEventKind::Rpc(record) => {
            if control.observe(&record) {
                return true;
            }
            if control.changing.load(Ordering::Acquire) && record["type"] != "extension_ui_request"
            {
                return true;
            }
            ChatEvent::Rpc {
                record,
                epoch: control.epoch.load(Ordering::Acquire),
            }
        }
        RunEventKind::Exited(status) => ChatEvent::Exited {
            code: status.exit_code,
        },
        RunEventKind::StartFailed(error) | RunEventKind::IoFailed { error, .. } => {
            ChatEvent::Error {
                message: error.to_string(),
            }
        }
        RunEventKind::StopFailed(error) => ChatEvent::Error {
            message: format!("资源回收未确认：{error:?}"),
        },
        RunEventKind::Cleaned => ChatEvent::Cleaned,
    };
    channel.send(event).is_ok()
}
#[cfg(test)]
fn wait_for_cleanup(completion: &Completion) -> Result<(), BridgeError> {
    let done = completion.0.lock().map_err(|_| BridgeError::Poisoned)?;
    let (done, _) = completion
        .1
        .wait_timeout_while(done, Duration::from_secs(5), |done| !*done)
        .map_err(|_| BridgeError::Poisoned)?;
    if !*done {
        return Err(BridgeError::Invalid(
            "旧资源仍在回收，请稍后重试；未确认前不会启动新进程".into(),
        ));
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_confirmed_cleanup_completes() {
        assert!(wait_for_cleanup(&Arc::new((Mutex::new(true), Condvar::new()))).is_ok());
    }
}

#[cfg(all(test, unix))]
#[path = "mode_exclusion_tests.rs"]
mod mode_exclusion_tests;
