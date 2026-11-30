//! Desktop identity binding; no execution threads or resource lifecycle here.
use super::{AppMessage, ProcessGeneration, SessionId};
use crate::terminal_session::FailureStage;
use async_channel::Sender;
use lure_pi_runtime::{
    IoOperation, LaunchRequest, PiRun, PiRuntime, RunEvent, RunEventKind, RunEventSink,
    RuntimeError, StopFailure, TerminalSize,
};
use std::{path::PathBuf, sync::Arc};

/// Desktop test/assembly port. Each start binds exactly one session and generation.
pub trait SessionRuntimePort {
    /// # Errors
    /// Returns synchronous control-plane failure, not an asynchronous launch failure.
    fn start(
        &mut self,
        session: SessionId,
        generation: ProcessGeneration,
        directory: PathBuf,
        size: TerminalSize,
        messages: Sender<AppMessage>,
    ) -> Result<Box<dyn SessionRunControl>, String>;
}
/// Nonblocking runtime commands; implementations must request stop on Drop as well.
pub trait SessionRunControl {
    /// # Errors
    /// Returns a command enqueue diagnostic.
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String>;
    /// # Errors
    /// Returns a command enqueue diagnostic.
    fn resize(&mut self, size: TerminalSize) -> Result<(), String>;
    fn request_stop(&mut self);
}
pub(super) struct DesktopRuntime(Result<PiRuntime, RuntimeError>);
impl DesktopRuntime {
    pub(super) fn new() -> Self {
        Self(PiRuntime::new())
    }
}
impl SessionRuntimePort for DesktopRuntime {
    fn start(
        &mut self,
        session: SessionId,
        generation: ProcessGeneration,
        directory: PathBuf,
        size: TerminalSize,
        messages: Sender<AppMessage>,
    ) -> Result<Box<dyn SessionRunControl>, String> {
        let runtime = self.0.as_ref().map_err(ToString::to_string)?;
        let run = runtime
            .start(
                LaunchRequest { directory, size },
                Arc::new(DesktopEventSink {
                    session,
                    generation,
                    messages,
                }),
            )
            .map_err(|error| error.to_string())?;
        Ok(Box::new(DesktopRunControl { id: run.id(), run }))
    }
}
struct DesktopRunControl {
    id: lure_pi_runtime::RunId,
    run: PiRun,
}
impl SessionRunControl for DesktopRunControl {
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        debug_assert_eq!(self.id, self.run.id());
        self.run.write_all(bytes).map_err(|error| error.to_string())
    }
    fn resize(&mut self, size: TerminalSize) -> Result<(), String> {
        self.run.resize(size).map_err(|error| error.to_string())
    }
    fn request_stop(&mut self) {
        self.run.request_stop();
    }
}
struct DesktopEventSink {
    session: SessionId,
    generation: ProcessGeneration,
    messages: Sender<AppMessage>,
}
impl RunEventSink for DesktopEventSink {
    fn send(&self, event: RunEvent) -> bool {
        let Self {
            session,
            generation,
            messages,
        } = self;
        let (session, generation) = (*session, *generation);
        let message = match event.kind {
            RunEventKind::Started => AppMessage::Started {
                session,
                generation,
            },
            RunEventKind::StartFailed(error) => AppMessage::StartFailed {
                session,
                generation,
                message: error.to_string(),
            },
            RunEventKind::Output(data) => AppMessage::Output {
                session,
                generation,
                data,
            },
            RunEventKind::Exited(status) => AppMessage::Exited {
                session,
                generation,
                status,
            },
            RunEventKind::IoFailed { operation, error } => AppMessage::IoFailed {
                session,
                generation,
                stage: match operation {
                    IoOperation::Read => FailureStage::Read,
                    IoOperation::Write => FailureStage::Write,
                    IoOperation::Resize => FailureStage::Resize,
                },
                message: error.to_string(),
            },
            RunEventKind::Cleaned => AppMessage::Cleaned {
                session,
                generation,
                result: Ok(()),
            },
            RunEventKind::StopFailed(failure) => AppMessage::StopFailed {
                session,
                generation,
                message: match failure {
                    StopFailure::DeadlineExceeded => {
                        "终端资源关闭超过 5 秒，仍在等待回收；请稍后重试".into()
                    }
                    StopFailure::ConfirmationFailed(error) => error.to_string(),
                    StopFailure::CleanupUnconfirmed(error) => {
                        format!("{error}；该目录保持隔离，请重新打开应用")
                    }
                },
            },
        };
        // Production uses an unbounded channel. Bounded/full or closed channels fail fast too.
        messages.try_send(message).is_ok()
    }
    fn is_closed(&self) -> bool {
        self.messages.is_closed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Closed;
    impl RunEventSink for Closed {
        fn send(&self, _: RunEvent) -> bool {
            false
        }
        fn is_closed(&self) -> bool {
            true
        }
    }
    #[test]
    fn desktop_sink_maps_identity_operations_and_cleanup_without_blocking() {
        let directory = tempfile::tempdir().unwrap();
        let mut registry = crate::terminal_session::SessionRegistry::default();
        let (session, _) = registry.open_or_get(
            crate::project_catalog::ProjectDirectory::new(directory.path()).unwrap(),
            |_| (),
        );
        let generation = ProcessGeneration::default().next();
        let runtime = PiRuntime::new().unwrap();
        let run = runtime
            .start(
                LaunchRequest {
                    directory: directory.path().into(),
                    size: TerminalSize::new(80, 24),
                },
                Arc::new(Closed),
            )
            .unwrap();
        let (messages, receiver) = async_channel::bounded(1);
        let sink = DesktopEventSink {
            session,
            generation,
            messages,
        };
        let event = |kind| RunEvent {
            run: run.id(),
            kind,
        };
        assert!(sink.send(event(RunEventKind::Started)));
        assert!(!sink.send(event(RunEventKind::Output(b"full".to_vec()))));
        let message = receiver.try_recv().unwrap();
        assert_eq!(message.session(), session);
        assert_eq!(message.generation(), generation);
        assert!(matches!(message, AppMessage::Started { .. }));
        for operation in [IoOperation::Read, IoOperation::Write, IoOperation::Resize] {
            assert!(sink.send(event(RunEventKind::IoFailed {
                operation,
                error: RuntimeError::Io("failed".into())
            })));
            assert!(
                matches!(receiver.try_recv().unwrap(),AppMessage::IoFailed{stage,..} if stage == match operation {IoOperation::Read=>FailureStage::Read,IoOperation::Write=>FailureStage::Write,IoOperation::Resize=>FailureStage::Resize})
            );
        }
        for failure in [
            StopFailure::DeadlineExceeded,
            StopFailure::ConfirmationFailed(RuntimeError::Io("failed".into())),
            StopFailure::CleanupUnconfirmed(RuntimeError::CleanupUnconfirmed("unknown".into())),
        ] {
            assert!(sink.send(event(RunEventKind::StopFailed(failure))));
            assert!(matches!(
                receiver.try_recv().unwrap(),
                AppMessage::StopFailed { .. }
            ));
        }
        assert!(sink.send(event(RunEventKind::Cleaned)));
        assert!(matches!(
            receiver.try_recv().unwrap(),
            AppMessage::Cleaned { result: Ok(()), .. }
        ));
        drop(receiver);
        assert!(sink.is_closed());
        assert!(!sink.send(event(RunEventKind::Started)));
    }
}
