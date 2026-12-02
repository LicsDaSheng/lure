//! 桌面进程注册表与 IPC；正文由 Pi RPC 提供。
use crate::{
    chat_protocol::{ChatCommand, ChatEvent},
    chat_sessions::ChatControl,
};
use lure_pi_runtime::{
    LaunchRequest, PiRun, PiRuntime, RunEvent, RunEventKind, RunEventSink, TerminalSize,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};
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
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridSize {
    columns: u16,
    rows: u16,
    pixel_width: u16,
    pixel_height: u16,
}
impl GridSize {
    fn validate(self) -> Result<TerminalSize, BridgeError> {
        if self.columns == 0 || self.rows == 0 || self.columns > 1000 || self.rows > 1000 {
            return Err(BridgeError::Invalid("终端尺寸超出范围".into()));
        }
        Ok(TerminalSize::with_pixels(
            self.columns,
            self.rows,
            self.pixel_width,
            self.pixel_height,
        ))
    }
}
#[derive(Serialize)]
#[cfg_attr(test, derive(Deserialize))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalEvent {
    Started,
    Output { bytes: Vec<u8> },
    Exited { code: u32 },
    Error { message: String },
    Cleaned,
}
type Completion = Arc<(Mutex<bool>, Condvar)>;
struct Sink {
    sender: mpsc::Sender<RunEvent>,
    closed: Arc<AtomicBool>,
    completion: Completion,
}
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
#[derive(Clone, Copy, PartialEq, Eq)]
enum RunMode {
    Terminal,
    Chat,
}
struct Session {
    mode: RunMode,
    run: PiRun,
    directory: PathBuf,
    completion: Completion,
    control: Arc<ChatControl>,
}
pub struct Desktop {
    runtime: PiRuntime,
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
            sessions: Mutex::default(),
            closing: AtomicBool::new(false),
        })
    }
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, Session>>, BridgeError> {
        self.sessions.lock().map_err(|_| BridgeError::Poisoned)
    }
    /// 仅在全部旧进程回收后修改代理，避免新旧连接使用不同设置。
    pub fn set_proxy_enabled(&self, enabled: bool) -> Result<(), BridgeError> {
        let sessions = self.lock()?;
        if !sessions.is_empty() || self.closing.load(Ordering::Acquire) {
            return Err(BridgeError::Invalid("请先等待所有 Pi 进程回收".into()));
        }
        self.runtime.set_proxy_enabled(enabled);
        Ok(())
    }
    pub fn start(
        &self,
        id: String,
        directory: &std::path::Path,
        size: GridSize,
        channel: Channel<TerminalEvent>,
    ) -> Result<(), BridgeError> {
        self.start_run(
            id,
            directory,
            Some(size.validate()?),
            Output::Terminal(channel),
        )
    }
    pub(crate) fn start_chat(
        &self,
        id: String,
        directory: &std::path::Path,
        channel: Channel<ChatEvent>,
    ) -> Result<(), BridgeError> {
        self.start_run(id, directory, None, Output::Chat(channel))
    }
    fn start_run(
        &self,
        id: String,
        directory: &std::path::Path,
        size: Option<TerminalSize>,
        output: Output,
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
            return Err(BridgeError::Invalid(
                "该项目已有工作区，请关闭后再更换模式".into(),
            ));
        }
        let (sender, receiver) = mpsc::channel::<RunEvent>();
        let completion = Arc::new((Mutex::new(false), Condvar::new()));
        let closed = Arc::new(AtomicBool::new(false));
        let forwarding_closed = closed.clone();
        let mode = if size.is_some() {
            RunMode::Terminal
        } else {
            RunMode::Chat
        };
        let control = Arc::new(ChatControl::default());
        let event_control = control.clone();
        std::thread::Builder::new()
            .name("lure-ipc".into())
            .spawn(move || {
                while let Ok(event) = receiver.recv() {
                    let cleaned = matches!(event.kind, RunEventKind::Cleaned);
                    if !output.send(event.kind, &event_control) || cleaned {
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
        let run = if let Some(size) = size {
            self.runtime.start(
                LaunchRequest {
                    directory: directory.clone(),
                    size,
                },
                sink,
            )?
        } else {
            self.runtime.start_rpc(directory.clone(), None, sink)?
        };
        sessions.insert(
            id,
            Session {
                mode,
                run,
                directory,
                completion,
                control,
            },
        );
        Ok(())
    }
    pub fn write(&self, id: &str, bytes: &[u8]) -> Result<(), BridgeError> {
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(BridgeError::Invalid("单次输入过大".into()));
        }
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| BridgeError::Invalid("会话已关闭".into()))?;
        if session.mode != RunMode::Terminal {
            return Err(BridgeError::Invalid("对话模式不接受终端输入".into()));
        }
        session.run.write_all(bytes)?;
        Ok(())
    }
    pub fn resize(&self, id: &str, size: GridSize) -> Result<(), BridgeError> {
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| BridgeError::Invalid("会话已关闭".into()))?;
        if session.mode != RunMode::Terminal {
            return Err(BridgeError::Invalid("对话模式不接受终端尺寸".into()));
        }
        session.run.resize(size.validate()?)?;
        Ok(())
    }
    pub(crate) fn send_chat(&self, id: &str, command: ChatCommand) -> Result<(), BridgeError> {
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| BridgeError::Invalid("会话已关闭".into()))?;
        if session.mode != RunMode::Chat {
            return Err(BridgeError::Invalid("终端模式不接受对话请求".into()));
        }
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
    pub(crate) fn chat_control(
        &self,
        id: &str,
    ) -> Result<(Arc<ChatControl>, PathBuf), BridgeError> {
        let sessions = self.lock()?;
        let session = sessions
            .get(id)
            .filter(|s| s.mode == RunMode::Chat)
            .ok_or_else(|| BridgeError::Invalid("对话进程已关闭".into()))?;
        Ok((session.control.clone(), session.directory.clone()))
    }
    pub(crate) fn send_session_rpc(
        &self,
        id: &str,
        record: serde_json::Value,
    ) -> Result<(), BridgeError> {
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(id)
            .filter(|s| s.mode == RunMode::Chat)
            .ok_or_else(|| BridgeError::Invalid("对话进程已关闭".into()))?;
        session.run.send_rpc(record)?;
        Ok(())
    }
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
    }
    pub fn shutdown(&self) -> Result<(), BridgeError> {
        self.closing.store(true, Ordering::Release);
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
        Ok(())
    }
}
enum Output {
    Terminal(Channel<TerminalEvent>),
    Chat(Channel<ChatEvent>),
}
impl Output {
    fn send(&self, event: RunEventKind, control: &ChatControl) -> bool {
        match self {
            Self::Terminal(channel) => {
                let event = match event {
                    RunEventKind::Started => TerminalEvent::Started,
                    RunEventKind::Output(bytes) => TerminalEvent::Output { bytes },
                    RunEventKind::Exited(status) => TerminalEvent::Exited {
                        code: status.exit_code,
                    },
                    RunEventKind::StartFailed(error) | RunEventKind::IoFailed { error, .. } => {
                        TerminalEvent::Error {
                            message: error.to_string(),
                        }
                    }
                    RunEventKind::StopFailed(error) => TerminalEvent::Error {
                        message: format!("资源回收未确认：{error:?}"),
                    },
                    RunEventKind::Cleaned => TerminalEvent::Cleaned,
                    RunEventKind::Rpc(_) => return false,
                };
                channel.send(event).is_ok()
            }
            Self::Chat(channel) => {
                let event = match event {
                    RunEventKind::Started => ChatEvent::Started,
                    RunEventKind::Rpc(record) => {
                        if control.observe(&record) {
                            return true;
                        }
                        if control.changing.load(Ordering::Acquire)
                            && record["type"] != "extension_ui_request"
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
                    RunEventKind::Output(_) => return false,
                };
                channel.send(event).is_ok()
            }
        }
    }
}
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
    fn grid_rejects_zero_and_excessive_sizes() {
        for columns in [0, 1001] {
            assert!(
                GridSize {
                    columns,
                    rows: 24,
                    pixel_width: 0,
                    pixel_height: 0
                }
                .validate()
                .is_err()
            );
        }
        assert_eq!(
            GridSize {
                columns: 80,
                rows: 24,
                pixel_width: 640,
                pixel_height: 384
            }
            .validate()
            .unwrap()
            .pixel_width,
            640
        );
    }
    #[test]
    fn only_confirmed_cleanup_completes() {
        assert!(wait_for_cleanup(&Arc::new((Mutex::new(true), Condvar::new()))).is_ok());
    }
    #[cfg(unix)]
    #[test]
    #[expect(clippy::too_many_lines, reason = "端到端覆盖启动、代理切换和资源回收")]
    fn pty_ipc_roundtrip_and_confirmed_restart() {
        use std::{fs, os::unix::fs::PermissionsExt, process::Command, time::Instant};
        // 环境覆盖仅传入隔离子进程，不修改并发测试进程的环境。
        if std::env::var_os("LURE_BRIDGE_TEST_CHILD").is_none() {
            let root = tempfile::tempdir().unwrap();
            let executable = root.path().join("pi-fixture");
            fs::write(&executable, "#!/bin/sh\nprintf '\\033[36mready\\033[0m\\n'\nIFS= read -r line\nprintf 'received:%s\\n' \"$line\"\nexit 7\n").unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "bridge::tests::pty_ipc_roundtrip_and_confirmed_restart",
                    "--nocapture",
                ])
                .env("LURE_BRIDGE_TEST_CHILD", "1")
                .env("LURE_PI_PATH", executable)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            return;
        }
        let desktop = Desktop::new().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let size = GridSize {
            columns: 80,
            rows: 24,
            pixel_width: 640,
            pixel_height: 384,
        };
        let (sender, receiver) = mpsc::channel();
        let channel = Channel::new(move |body| {
            sender
                .send(body.deserialize::<TerminalEvent>().unwrap())
                .unwrap();
            Ok(())
        });
        desktop
            .start("first".into(), directory.path(), size, channel)
            .unwrap();
        assert!(desktop.set_proxy_enabled(true).is_err());
        assert!(
            desktop
                .start(
                    "duplicate".into(),
                    directory.path(),
                    size,
                    Channel::new(|_| Ok(()))
                )
                .is_err()
        );
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut bytes = Vec::new();
        loop {
            match receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap()
            {
                TerminalEvent::Started => {
                    desktop
                        .resize(
                            "first",
                            GridSize {
                                columns: 100,
                                ..size
                            },
                        )
                        .unwrap();
                    desktop.write("first", b"hello\n").unwrap();
                }
                TerminalEvent::Output { bytes: chunk } => bytes.extend(chunk),
                TerminalEvent::Exited { code } => {
                    assert_eq!(code, 7);
                    break;
                }
                TerminalEvent::Error { message } => panic!("{message}"),
                TerminalEvent::Cleaned => panic!("尚未请求停止，不应提前回收"),
            }
        }
        assert!(bytes.contains(&0x1b));
        assert!(String::from_utf8_lossy(&bytes).contains("received:hello"));
        desktop.stop("first").unwrap();
        desktop.set_proxy_enabled(true).unwrap();
        desktop.set_proxy_enabled(false).unwrap();
        assert!(desktop.write("first", b"late").is_err());
        desktop
            .start(
                "second".into(),
                directory.path(),
                size,
                Channel::new(|_| Ok(())),
            )
            .unwrap();
        assert!(desktop.begin_close());
        assert!(!desktop.begin_close());
        desktop.shutdown().unwrap();
        assert!(desktop.lock().unwrap().is_empty());
        desktop.resume();
        assert!(!desktop.closing.load(Ordering::Acquire));
    }
    #[cfg(unix)]
    #[test]
    fn chat_ipc_and_terminal_share_one_directory_reservation() {
        use std::{fs, os::unix::fs::PermissionsExt, process::Command, time::Instant};
        if std::env::var_os("LURE_CHAT_TEST_CHILD").is_none() {
            let root = tempfile::tempdir().unwrap();
            let executable = root.path().join("rpc-fixture");
            fs::write(&executable, "#!/bin/sh\n[ \"$1\" = --mode ] && [ \"$2\" = rpc ] || exit 9\nwhile IFS= read -r line; do printf '%s\\n' \"$line\"; done\n").unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "bridge::tests::chat_ipc_and_terminal_share_one_directory_reservation",
                    "--nocapture",
                ])
                .env("LURE_CHAT_TEST_CHILD", "1")
                .env("LURE_PI_PATH", executable)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            return;
        }
        let desktop = Desktop::new().unwrap();
        let root = tempfile::tempdir().unwrap();
        let (sender, receiver) = mpsc::channel();
        let channel = Channel::new(move |body| {
            sender
                .send(body.deserialize::<serde_json::Value>().unwrap())
                .unwrap();
            Ok(())
        });
        desktop
            .start_chat("chat".into(), root.path(), channel)
            .unwrap();
        let size = GridSize {
            columns: 80,
            rows: 24,
            pixel_width: 640,
            pixel_height: 384,
        };
        assert!(
            desktop
                .start(
                    "terminal".into(),
                    root.path(),
                    size,
                    Channel::new(|_| Ok(()))
                )
                .is_err()
        );
        assert!(
            desktop
                .start_chat("another".into(), root.path(), Channel::new(|_| Ok(())))
                .is_err()
        );
        assert!(desktop.write("chat", b"wrong transport").is_err());
        assert!(desktop.resize("chat", size).is_err());
        let deadline = Instant::now() + Duration::from_secs(15);
        while receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap()["kind"]
            != "started"
        {}
        desktop
            .send_chat("chat", ChatCommand::GetState { id: "state".into() })
            .unwrap();
        let output = receiver.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(output["kind"], "rpc");
        assert_eq!(output["record"]["id"], "state");
        desktop.stop("chat").unwrap();
        assert!(
            desktop
                .send_chat("chat", ChatCommand::GetState { id: "late".into() })
                .is_err()
        );
        desktop
            .start_chat("reopened".into(), root.path(), Channel::new(|_| Ok(())))
            .unwrap();
        desktop.shutdown().unwrap();
    }
}

#[cfg(all(test, unix))]
#[path = "mode_exclusion_tests.rs"]
mod mode_exclusion_tests;
