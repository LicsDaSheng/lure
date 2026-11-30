//! Lifecycle rules independent of GPUI and concrete process handles.
use super::ProcessGeneration;
use crate::terminal::{TerminalGrid, TerminalPalette};
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailureStage {
    Start,
    Read,
    Write,
    Resize,
    Stop,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionFailure {
    pub stage: FailureStage,
    pub message: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExitInfo {
    pub code: u32,
    pub success: bool,
    pub signal: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Lifecycle {
    Starting,
    Running,
    Stopping {
        process_alive: bool,
        exit: Option<ExitInfo>,
    },
    Exited(Option<ExitInfo>),
    StartFailed(SessionFailure),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionPhase {
    Starting,
    Running,
    Stopping,
    Exited,
    Error,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SessionSnapshot {
    pub process_running: bool,
    pub pi_working: bool,
}

pub enum SessionEvent<'a> {
    Started,
    StartFailed(String),
    Output(&'a [u8]),
    Exited(ExitInfo),
    Failed(SessionFailure),
    Cleaned(Result<(), String>),
}

pub struct TerminalSession {
    pub name: String,
    pub directory: PathBuf,
    pub terminal: TerminalGrid,
    pub dimensions: (u16, u16),
    generation: ProcessGeneration,
    lifecycle: Lifecycle,
    health: Option<SessionFailure>,
}
impl TerminalSession {
    #[must_use]
    pub fn new(name: String, directory: PathBuf, dimensions: (u16, u16)) -> Self {
        Self {
            name,
            directory,
            terminal: TerminalGrid::new(dimensions.1, dimensions.0),
            dimensions,
            generation: ProcessGeneration::default(),
            lifecycle: Lifecycle::Exited(None),
            health: None,
        }
    }
    #[must_use]
    pub fn generation(&self) -> ProcessGeneration {
        self.generation
    }
    #[must_use]
    pub fn lifecycle(&self) -> &Lifecycle {
        &self.lifecycle
    }
    #[must_use]
    pub fn phase(&self) -> SessionPhase {
        match &self.lifecycle {
            Lifecycle::Stopping { .. } => SessionPhase::Stopping,
            Lifecycle::Exited(_) => SessionPhase::Exited,
            Lifecycle::StartFailed(_) => SessionPhase::Error,
            _ if self.health.is_some() => SessionPhase::Error,
            Lifecycle::Starting => SessionPhase::Starting,
            Lifecycle::Running => SessionPhase::Running,
        }
    }
    #[must_use]
    pub fn failure(&self) -> Option<&SessionFailure> {
        match &self.lifecycle {
            Lifecycle::StartFailed(failure) => Some(failure),
            _ => self.health.as_ref(),
        }
    }
    #[must_use]
    pub fn exit(&self) -> Option<&ExitInfo> {
        match &self.lifecycle {
            Lifecycle::Exited(exit) | Lifecycle::Stopping { exit, .. } => exit.as_ref(),
            _ => None,
        }
    }
    #[must_use]
    pub fn snapshot(&self) -> SessionSnapshot {
        let process_running = matches!(
            self.lifecycle,
            Lifecycle::Running
                | Lifecycle::Stopping {
                    process_alive: true,
                    ..
                }
        );
        SessionSnapshot {
            process_running,
            pi_working: self.phase() == SessionPhase::Running && self.terminal.is_working(),
        }
    }
    /// Begin only after the previous runtime has confirmed cleanup.
    pub fn begin(&mut self) {
        self.generation = self.generation.next();
        self.lifecycle = Lifecycle::Starting;
        self.health = None;
        self.terminal = TerminalGrid::new(self.dimensions.1, self.dimensions.0);
    }
    pub fn request_stop(&mut self) {
        if matches!(self.lifecycle, Lifecycle::Stopping { .. }) {
            return;
        }
        let process_alive = self.snapshot().process_running;
        self.lifecycle = Lifecycle::Stopping {
            process_alive,
            exit: self.exit().cloned(),
        };
        self.terminal.clear_program_activity();
    }
    /// One generation gate for every process event, independent of view selection.
    pub fn apply(
        &mut self,
        generation: ProcessGeneration,
        event: SessionEvent<'_>,
        palette: TerminalPalette,
    ) -> bool {
        if generation != self.generation {
            return false;
        }
        match event {
            SessionEvent::Started if matches!(self.lifecycle, Lifecycle::Starting) => {
                self.lifecycle = Lifecycle::Running;
                self.terminal.clear_program_activity();
            }
            SessionEvent::StartFailed(message) if matches!(self.lifecycle, Lifecycle::Starting) => {
                self.lifecycle = Lifecycle::StartFailed(SessionFailure {
                    stage: FailureStage::Start,
                    message,
                });
                self.terminal.clear_program_activity();
            }
            SessionEvent::Output(bytes)
                if matches!(self.lifecycle, Lifecycle::Starting | Lifecycle::Running) =>
            {
                self.terminal.set_palette(palette);
                self.terminal.process(bytes);
            }
            SessionEvent::Exited(exit) => {
                self.lifecycle = if matches!(self.lifecycle, Lifecycle::Stopping { .. }) {
                    Lifecycle::Stopping {
                        process_alive: false,
                        exit: Some(exit),
                    }
                } else {
                    Lifecycle::Exited(Some(exit))
                };
                self.terminal.clear_program_activity();
            }
            SessionEvent::Failed(failure) => {
                self.health = Some(failure);
                self.terminal.clear_program_activity();
            }
            SessionEvent::Cleaned(result) => {
                self.lifecycle = Lifecycle::Exited(self.exit().cloned());
                self.health = result.err().map(|message| SessionFailure {
                    stage: FailureStage::Stop,
                    message,
                });
            }
            _ => return false,
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn session() -> TerminalSession {
        let mut session = TerminalSession::new("test".into(), "/test".into(), (40, 2));
        session.begin();
        session
    }
    fn apply(session: &mut TerminalSession, event: SessionEvent<'_>) -> bool {
        session.apply(session.generation(), event, TerminalPalette::default())
    }
    #[test]
    fn exit_keeps_final_content_and_full_status() {
        let mut state = session();
        apply(&mut state, SessionEvent::Started);
        apply(
            &mut state,
            SessionEvent::Output(b"final\x1b]7501;state=working\x07"),
        );
        assert!(state.snapshot().pi_working);
        let lines = state.terminal.lines();
        let exit = ExitInfo {
            code: 1,
            success: false,
            signal: Some("TERM".into()),
        };
        apply(&mut state, SessionEvent::Exited(exit.clone()));
        assert_eq!(state.terminal.lines(), lines);
        assert_eq!(state.exit(), Some(&exit));
        assert_eq!(state.snapshot(), SessionSnapshot::default());
        assert!(!apply(&mut state, SessionEvent::Output(b"late")));
    }
    #[test]
    fn faults_do_not_invent_process_exit_and_stale_events_do_not_change_state() {
        let mut state = session();
        let old = state.generation();
        apply(&mut state, SessionEvent::Started);
        apply(
            &mut state,
            SessionEvent::Failed(SessionFailure {
                stage: FailureStage::Write,
                message: "broken".into(),
            }),
        );
        assert!(state.snapshot().process_running);
        assert_eq!(state.phase(), SessionPhase::Error);
        state.request_stop();
        assert!(!apply(&mut state, SessionEvent::Output(b"discard")));
        apply(&mut state, SessionEvent::Cleaned(Ok(())));
        state.begin();
        assert!(!state.apply(old, SessionEvent::Started, TerminalPalette::default()));
        assert_eq!(state.phase(), SessionPhase::Starting);
        assert!(state.failure().is_none());
    }
}
