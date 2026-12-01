#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalSize {
    pub columns: u16,
    pub rows: u16,
    /// 字符网格总宽度（像素）。终端应用据此推导字符单元尺寸，用于内联图片与布局。
    pub pixel_width: u16,
    /// 字符网格总高度（像素）。
    pub pixel_height: u16,
}

impl TerminalSize {
    #[must_use]
    pub const fn new(columns: u16, rows: u16) -> Self {
        Self {
            columns,
            rows,
            pixel_width: 0,
            pixel_height: 0,
        }
    }

    #[must_use]
    pub const fn with_pixels(columns: u16, rows: u16, pixel_width: u16, pixel_height: u16) -> Self {
        Self {
            columns,
            rows,
            pixel_width,
            pixel_height,
        }
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExitStatus {
    pub exit_code: u32,
    pub success: bool,
    pub signal: Option<String>,
}

/// Process-wide identity of one launch attempt; never a PID or desktop session ID.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RunId(u64);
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
/// Directory and initial grid for ordinary Pi; executable and environment policy are internal.
pub struct LaunchRequest {
    pub directory: std::path::PathBuf,
    pub size: TerminalSize,
}
#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("终端列数和行数必须大于零")]
    InvalidSize,
    #[error("工作目录无效：{0}")]
    Directory(String),
    #[error("旧终端资源仍在回收，请稍后重试")]
    DirectoryBusy,
    #[error("无法创建环境运行时：{0}")]
    Environment(String),
    #[error("无法创建 PTY：{0}")]
    PtyOpen(String),
    #[error("无法启动 Pi：{0}")]
    PtySpawn(String),
    #[error("无法打开 PTY 输入输出：{0}")]
    PtyStream(String),
    #[error("后台运行任务不可用：{0}")]
    WorkerUnavailable(String),
    #[error("终端命令通道已关闭")]
    CommandChannelClosed,
    #[error("终端输入输出失败：{0}")]
    Io(String),
    #[error("无法确认资源回收：{0}")]
    CleanupUnconfirmed(String),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IoOperation {
    Read,
    Write,
    Resize,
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
    Output(Vec<u8>),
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
impl From<crate::pty::PtyError> for RuntimeError {
    fn from(error: crate::pty::PtyError) -> Self {
        use crate::pty::PtyError;
        match error {
            PtyError::InvalidSize => Self::InvalidSize,
            PtyError::InvalidWorkingDirectory(s) => Self::Directory(s),
            PtyError::Open(s) => Self::PtyOpen(s),
            PtyError::Spawn(s) => Self::PtySpawn(s),
            PtyError::Stream(s) => Self::PtyStream(s),
            PtyError::CleanupUnconfirmed(s) => Self::CleanupUnconfirmed(s),
            e => Self::Io(e.to_string()),
        }
    }
}
impl From<crate::launch::PiLaunchError> for RuntimeError {
    fn from(error: crate::launch::PiLaunchError) -> Self {
        use crate::launch::PiLaunchError;
        match error {
            PiLaunchError::Environment(e) => Self::Environment(e.to_string()),
            PiLaunchError::Directory(e) => Self::Directory(e.to_string()),
            PiLaunchError::NotDirectory => Self::Directory("工作目录不是文件夹".into()),
            PiLaunchError::Spawn(e) => e.into(),
        }
    }
}
