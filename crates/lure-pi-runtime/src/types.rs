#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExitStatus {
    pub exit_code: u32,
    pub success: bool,
    pub signal: Option<String>,
}

/// Process-wide identity of one launch attempt; never a PID or desktop session ID.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RunId(u64);
impl std::fmt::Display for RunId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}
impl RunId {
    pub(crate) fn allocate() -> Result<Self, RuntimeError> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        NEXT.fetch_update(
            std::sync::atomic::Ordering::Relaxed,
            std::sync::atomic::Ordering::Relaxed,
            |id| id.checked_add(1),
        )
        .map(Self)
        .map_err(|_| RuntimeError::WorkerUnavailable("run identity exhausted".into()))
    }
}
#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("工作目录无效：{0}")]
    Directory(String),
    #[error("旧进程资源仍在回收，请稍后重试")]
    DirectoryBusy,
    #[error("无法创建环境运行时：{0}")]
    Environment(String),
    #[error("后台运行任务不可用：{0}")]
    WorkerUnavailable(String),
    #[error("RPC 命令通道已关闭")]
    CommandChannelClosed,
    #[error("RPC 输入输出失败：{0}")]
    Io(String),
    #[error("无法确认资源回收：{0}")]
    CleanupUnconfirmed(String),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IoOperation {
    Read,
    Write,
}
#[derive(Debug)]
pub enum StopFailure {
    DeadlineExceeded,
    ConfirmationFailed(RuntimeError),
    CleanupUnconfirmed(RuntimeError),
}
#[derive(Debug)]
pub struct RunEvent {
    pub run: RunId,
    pub kind: RunEventKind,
}
#[derive(Debug)]
pub enum RunEventKind {
    Started,
    StartFailed(RuntimeError),
    /// Pi RPC 的完整 JSONL 记录，不包含终端字节。
    Rpc(serde_json::Value),
    Exited(ExitStatus),
    IoFailed {
        operation: IoOperation,
        error: RuntimeError,
    },
    StopFailed(StopFailure),
    /// Emitted only after successful cleanup and worker join, never on timeout.
    Cleaned,
}
/// A per-run, nonblocking, non-panicking event port. Do not call UI or reenter runtime.
pub trait RunEventSink: Send + Sync + 'static {
    /// False means the consumer disappeared: stop is requested but cleanup continues.
    fn send(&self, event: RunEvent) -> bool;
    fn is_closed(&self) -> bool;
}
impl From<crate::launch::PiLaunchError> for RuntimeError {
    fn from(error: crate::launch::PiLaunchError) -> Self {
        use crate::launch::PiLaunchError;
        match error {
            PiLaunchError::Environment(e) => Self::Environment(e.to_string()),
            PiLaunchError::Directory(e) => Self::Directory(e.to_string()),
            PiLaunchError::NotDirectory => Self::Directory("工作目录不是文件夹".into()),
        }
    }
}
