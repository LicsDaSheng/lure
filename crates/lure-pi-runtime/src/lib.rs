//! Pi JSONL RPC 的无 GUI 运行边界。
//!
//! [`PiRuntime`] 解析登录 shell 环境，在项目目录启动 `pi --mode rpc`。
//! 已核验的恢复按规范化目录与 Pi 会话 ID 持有运行租约，正文与操作通过结构化 RPC 传递。
//! 请求成功入队不代表 I/O 已完成，异步错误通过 [`RunEventSink`] 报告。
//!
//! [`PiRun::request_stop`] 和 Drop 不阻塞；只有 [`RunEventKind::Cleaned`]
//! 表示 worker 已 join 且租约已释放。五秒超时只是诊断，不能据此复用会话。
//! 无法确认回收的租约会被隔离至进程退出；不承诺终止全部后代进程。
//! 自然退出后仍需 stop/Drop 完成回收。事件接收器应快速、非阻塞、不 panic，
//! 不调用 UI 或重入运行时；[`SessionIndex`] 只读查询会话元数据。
//!
//! ```no_run
//! use lure_pi_runtime::{PiRun, PiRuntime, RunEventSink, RuntimeError};
//! use std::{path::PathBuf, sync::Arc};
//! fn start_here(events: Arc<dyn RunEventSink>) -> Result<PiRun, RuntimeError> {
//!     PiRuntime::new()?.start_rpc(PathBuf::from("."), None, events)
//! }
//! ```
mod session_index;
pub use session_index::{
    SessionIndex, SessionList, SessionSummary, SessionTarget, confirm_first_prompt,
    resolve_session, saved_session, session_page,
};
mod directory;
mod env;
mod launch;
mod reaper;
mod rpc;
mod runtime;
mod types;
pub use runtime::{PiRun, PiRuntime};
pub use types::{
    ExitStatus, IoOperation, RunEvent, RunEventKind, RunEventSink, RunId, RuntimeError, StopFailure,
};
