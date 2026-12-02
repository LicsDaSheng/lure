//! Ordinary interactive Pi execution without a GUI or terminal parser.
//!
//! [`PiRuntime`] resolves the login-shell environment and starts Pi on a managed
//! worker. Commands and raw output are unbounded queues; successful enqueue is
//! not I/O completion. [`PiRun::request_stop`] and Drop never wait for the worker.
//! Only [`RunEventKind::Cleaned`] proves join and cleanup; a five-second deadline
//! is diagnostic, not permission to reuse the directory. Unconfirmed cleanup
//! quarantines the canonical directory across runtime instances until process exit.
//! Natural exit retains ownership until stop/Drop. This does not promise complete
//! descendant process-tree termination. PTY 与 RPC 互斥运行；会话正文只通过 Pi RPC 获取，SessionIndex 仅只读查询列表元数据。
//!
//! Each start needs its own fast, nonblocking, non-panicking [`RunEventSink`].
//! Sinks must not call UI code or reenter runtime operations. Consumers may wait
//! for events off the UI thread, but must never interpret a timeout as cleanup.
//!
//! ```no_run
//! use lure_pi_runtime::{LaunchRequest, PiRun, PiRuntime, RunEventSink, RuntimeError, TerminalSize};
//! use std::{path::PathBuf, sync::Arc};
//! fn start_here(events: Arc<dyn RunEventSink>) -> Result<PiRun, RuntimeError> {
//!     PiRuntime::new()?.start(LaunchRequest {
//!         directory: PathBuf::from("."),
//!         size: TerminalSize::with_pixels(80, 24, 640, 384),
//!     }, events)
//! }
//! // Keep the PiRun; request_stop() then observe Cleaned through your event sink.
//! ```
//!
//! Low-level execution is deliberately not a public alternate launch path:
//! ```compile_fail
//! use lure_pi_runtime::pty::PtyProcess;
//! ```
mod session_index;
pub use session_index::{SessionIndex, SessionList, SessionSummary};
mod directory;
mod env;
mod launch;
mod pty;
mod reaper;
mod rpc;
mod runtime;
mod types;
pub use runtime::{PiRun, PiRuntime};
pub use types::{
    ExitStatus, IoOperation, LaunchRequest, RunEvent, RunEventKind, RunEventSink, RunId,
    RuntimeError, StopFailure, TerminalSize,
};
