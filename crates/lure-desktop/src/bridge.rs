//! 桌面 PTY 进程注册表与 IPC。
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
struct Session {
    run: PiRun,
    directory: PathBuf,
    completion: Completion,
}
pub struct Desktop {
    runtime: PiRuntime,
    sessions: Mutex<HashMap<String, Session>>,
    closing: AtomicBool,
}
impl Desktop {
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
    pub fn start(
        &self,
        id: String,
        directory: &std::path::Path,
        size: GridSize,
        channel: Channel<TerminalEvent>,
    ) -> Result<(), BridgeError> {
        let size = size.validate()?;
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
            return Err(BridgeError::Invalid("该项目已有终端工作区".into()));
        }
        let (sender, receiver) = mpsc::channel::<RunEvent>();
        let completion = Arc::new((Mutex::new(false), Condvar::new()));
        let closed = Arc::new(AtomicBool::new(false));
        let forwarding_closed = closed.clone();
        std::thread::Builder::new()
            .name("lure-ipc".into())
            .spawn(move || {
                while let Ok(event) = receiver.recv() {
                    let cleaned = matches!(event.kind, RunEventKind::Cleaned);
                    if !send_output(&channel, event.kind) || cleaned {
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
        let run = self.runtime.start(
            LaunchRequest {
                directory: directory.clone(),
                size,
            },
            sink,
        )?;
        sessions.insert(
            id,
            Session {
                run,
                directory,
                completion,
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
        session.run.write_all(bytes)?;
        Ok(())
    }
    pub fn resize(&self, id: &str, size: GridSize) -> Result<(), BridgeError> {
        let mut sessions = self.lock()?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| BridgeError::Invalid("会话已关闭".into()))?;
        session.run.resize(size.validate()?)?;
        Ok(())
    }
    pub fn stop(&self, id: &str) -> Result<(), BridgeError> {
        let completion = {
            let mut sessions = self.lock()?;
            let Some(session) = sessions.get_mut(id) else {
                return Ok(());
            };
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
fn send_output(channel: &Channel<TerminalEvent>, event: RunEventKind) -> bool {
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
    };
    channel.send(event).is_ok()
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
}
