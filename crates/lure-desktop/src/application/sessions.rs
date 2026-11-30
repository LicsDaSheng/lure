//! Session use cases: single registry, event gate and managed runtime resources.
pub mod runtime_port;
use crate::platform::graphics::{GraphicsOwner, GraphicsResourceManager};
use crate::project_catalog::ProjectEntry;
use crate::terminal::{TerminalGrid, TerminalPalette, TerminalSelection, terminal_pixel_size};
use crate::terminal_session::{
    ExitInfo, FailureStage, ProcessGeneration, SessionEvent, SessionFailure, SessionPhase as Phase,
    SessionRegistry, SessionSnapshot as ProjectSessionSnapshot, TerminalSession,
    TerminalSessionId as SessionId,
};
use async_channel::Sender;
use lure_pi_runtime::TerminalSize;
use runtime_port::{DesktopRuntime, SessionRunControl, SessionRuntimePort};
use std::cell::RefCell;
use std::collections::BTreeSet;
use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;

fn runtime_size((columns, rows): (u16, u16)) -> TerminalSize {
    let (width, height) = terminal_pixel_size(columns, rows);
    TerminalSize::with_pixels(columns, rows, width, height)
}
pub enum AppMessage {
    Started {
        session: SessionId,
        generation: ProcessGeneration,
    },
    StartFailed {
        session: SessionId,
        generation: ProcessGeneration,
        message: String,
    },
    Output {
        session: SessionId,
        generation: ProcessGeneration,
        data: Vec<u8>,
    },
    Exited {
        session: SessionId,
        generation: ProcessGeneration,
        status: lure_pi_runtime::ExitStatus,
    },
    Cleaned {
        session: SessionId,
        generation: ProcessGeneration,
        result: Result<(), String>,
    },
    StopFailed {
        session: SessionId,
        generation: ProcessGeneration,
        message: String,
    },
    IoFailed {
        stage: FailureStage,
        session: SessionId,
        generation: ProcessGeneration,
        message: String,
    },
}

impl AppMessage {
    fn generation(&self) -> ProcessGeneration {
        match self {
            Self::Started { generation, .. }
            | Self::StartFailed { generation, .. }
            | Self::Output { generation, .. }
            | Self::Exited { generation, .. }
            | Self::IoFailed { generation, .. }
            | Self::Cleaned { generation, .. }
            | Self::StopFailed { generation, .. } => *generation,
        }
    }
    fn session(&self) -> SessionId {
        match self {
            Self::Started { session, .. }
            | Self::StartFailed { session, .. }
            | Self::Output { session, .. }
            | Self::Exited { session, .. }
            | Self::IoFailed { session, .. }
            | Self::Cleaned { session, .. }
            | Self::StopFailed { session, .. } => *session,
        }
    }
}

pub struct SessionState {
    model: TerminalSession,
    process: Option<Box<dyn SessionRunControl>>,
    restart_pending: bool,
    pub scroll_rows_accumulator: f32,
    pub selection: Option<TerminalSelection>,
}
impl std::ops::Deref for SessionState {
    type Target = TerminalSession;
    fn deref(&self) -> &Self::Target {
        &self.model
    }
}
impl SessionState {
    pub fn terminal_mut(&mut self) -> &mut TerminalGrid {
        &mut self.model.terminal
    }
}

pub struct SessionController {
    sessions: SessionRegistry<SessionState>,
    owned_sessions: BTreeSet<SessionId>,
    graphics: Rc<RefCell<GraphicsResourceManager>>,
    messages: Sender<AppMessage>,
    runtime: Box<dyn SessionRuntimePort>,
}
impl SessionController {
    #[must_use]
    pub fn new(
        messages: Sender<AppMessage>,
        graphics: Rc<RefCell<GraphicsResourceManager>>,
    ) -> Self {
        Self::with_runtime(messages, graphics, Box::new(DesktopRuntime::new()))
    }
    /// Inject the narrow desktop runtime port, not a PTY or launch-plan implementation.
    #[must_use]
    pub fn with_runtime(
        messages: Sender<AppMessage>,
        graphics: Rc<RefCell<GraphicsResourceManager>>,
        runtime: Box<dyn SessionRuntimePort>,
    ) -> Self {
        Self {
            sessions: SessionRegistry::default(),
            owned_sessions: BTreeSet::new(),
            messages,
            graphics,
            runtime,
        }
    }
    #[must_use]
    pub fn get(&self, id: SessionId) -> Option<&SessionState> {
        self.sessions.get(id)
    }
    pub fn get_mut(&mut self, id: SessionId) -> Option<&mut SessionState> {
        self.sessions.get_mut(id)
    }
    pub fn open_or_get(&mut self, project: ProjectEntry, dimensions: (u16, u16)) -> SessionId {
        let name = project.display_name();
        let directory = project.directory;
        let (id, created) = self
            .sessions
            .open_or_get(directory.clone(), |_| SessionState {
                model: TerminalSession::new(name, directory.path().to_path_buf(), dimensions),
                process: None,
                restart_pending: false,
                scroll_rows_accumulator: 0.0,
                selection: None,
            });
        if created {
            self.owned_sessions.insert(id);
            self.launch_session(id);
        }
        id
    }
    pub fn close(&mut self, id: SessionId) {
        if let Some(state) = self.sessions.get_mut(id)
            && let Some(run) = state.process.as_mut()
        {
            run.request_stop();
        }
        self.sessions.close(id);
        self.graphics.borrow_mut().release_session(id);
    }
    pub fn close_all(&mut self) {
        for state in self.sessions.values_mut() {
            if let Some(run) = state.process.as_mut() {
                run.request_stop();
            }
        }
        self.sessions.clear();
        for id in &self.owned_sessions {
            self.graphics.borrow_mut().release_session(*id);
        }
    }
    #[must_use]
    pub fn take_released_images(&mut self) -> Vec<Arc<gpui::RenderImage>> {
        let released = self
            .graphics
            .borrow_mut()
            .take_released_for(&self.owned_sessions);
        self.owned_sessions
            .retain(|id| self.sessions.get(*id).is_some());
        released
    }
    pub fn resize_all(&mut self, dimensions: (u16, u16)) {
        for state in self.sessions.values_mut() {
            if state.dimensions == dimensions {
                continue;
            }
            state.model.dimensions = dimensions;
            state.model.terminal.resize(dimensions.1, dimensions.0);
            if let Some(runtime) = state.process.as_mut()
                && let Err(message) = runtime.resize(runtime_size(dimensions))
            {
                let generation = state.generation();
                state.model.apply(
                    generation,
                    SessionEvent::Failed(SessionFailure {
                        stage: FailureStage::Resize,
                        message,
                    }),
                    TerminalPalette::default(),
                );
            }
        }
    }
    pub fn send_input(&mut self, id: SessionId, bytes: &[u8]) {
        let Some(state) = self.sessions.get_mut(id) else {
            return;
        };
        if state.phase() != Phase::Running {
            return;
        }
        if let Some(runtime) = state.process.as_mut()
            && let Err(message) = runtime.write_all(bytes)
        {
            let generation = state.generation();
            state.model.apply(
                generation,
                SessionEvent::Failed(SessionFailure {
                    stage: FailureStage::Write,
                    message,
                }),
                TerminalPalette::default(),
            );
        }
    }
    pub fn apply_event(
        &mut self,
        message: AppMessage,
        palette: TerminalPalette,
    ) -> Option<SessionId> {
        let mut output = None;
        let session_id = message.session();
        let state = self.sessions.get_mut(session_id)?;
        let generation = message.generation();
        if state.generation() != generation {
            return None;
        }
        let mut restart = false;
        match message {
            AppMessage::Started { .. } => {
                if state
                    .model
                    .apply(generation, SessionEvent::Started, palette)
                {
                    let dimensions = state.dimensions;
                    if let Some(runtime) = state.process.as_mut() {
                        let _ = runtime.resize(runtime_size(dimensions));
                    }
                }
            }
            AppMessage::StartFailed { message, .. } => {
                state
                    .model
                    .apply(generation, SessionEvent::StartFailed(message), palette);
            }
            AppMessage::Output { data, .. } => {
                if !state
                    .model
                    .apply(generation, SessionEvent::Output(&data), palette)
                {
                    return None;
                }
                self.graphics.borrow_mut().apply(
                    GraphicsOwner {
                        session: session_id,
                        generation,
                    },
                    state.model.terminal.take_graphics_changes(),
                );
                state.selection = None;
                output = Some(session_id);
                for response in state.terminal.take_responses() {
                    if let Some(runtime) = state.process.as_mut()
                        && let Err(message) = runtime.write_all(response.as_bytes())
                    {
                        state.model.apply(
                            generation,
                            SessionEvent::Failed(SessionFailure {
                                stage: FailureStage::Write,
                                message,
                            }),
                            palette,
                        );
                        break;
                    }
                }
            }
            AppMessage::Exited { status, .. } => {
                state.model.apply(
                    generation,
                    SessionEvent::Exited(ExitInfo {
                        code: status.exit_code,
                        success: status.success,
                        signal: status.signal,
                    }),
                    palette,
                );
            }
            AppMessage::IoFailed { stage, message, .. } => {
                state.model.apply(
                    generation,
                    SessionEvent::Failed(SessionFailure { stage, message }),
                    palette,
                );
            }
            AppMessage::StopFailed { message, .. } => {
                state.model.apply(
                    generation,
                    SessionEvent::Failed(SessionFailure {
                        stage: FailureStage::Stop,
                        message,
                    }),
                    palette,
                );
                state.restart_pending = false;
            }
            AppMessage::Cleaned { result, .. } => {
                state.process = None;
                restart = state.restart_pending && result.is_ok();
                state.restart_pending = false;
                state
                    .model
                    .apply(generation, SessionEvent::Cleaned(result), palette);
            }
        }
        if restart {
            self.launch_session(session_id);
        }
        output
    }

    #[must_use]
    pub fn snapshot(&self, path: &Path) -> ProjectSessionSnapshot {
        self.sessions
            .for_directory(path)
            .map(|session| session.snapshot())
            .unwrap_or_default()
    }

    fn launch_session(&mut self, id: SessionId) {
        let Some(state) = self.sessions.get_mut(id) else {
            return;
        };
        self.graphics.borrow_mut().release_session(id);
        state.model.begin();
        let generation = state.generation();
        let directory = state.directory.clone();
        let dimensions = state.dimensions;
        let result = self.runtime.start(
            id,
            generation,
            directory,
            runtime_size(dimensions),
            self.messages.clone(),
        );
        match result {
            Ok(runtime) => state.process = Some(runtime),
            Err(message) => {
                state.model.apply(
                    generation,
                    SessionEvent::StartFailed(message),
                    TerminalPalette::default(),
                );
            }
        }
    }

    pub fn restart(&mut self, id: SessionId) {
        let Some(state) = self.sessions.get_mut(id) else {
            return;
        };
        if state.phase() == Phase::Stopping {
            return;
        }
        state.model.terminal.clear_program_activity();
        if let Some(mut runtime) = state.process.take() {
            state.model.request_stop();
            state.restart_pending = true;
            runtime.request_stop();
        } else {
            self.launch_session(id);
        }
    }
}
impl Drop for SessionController {
    fn drop(&mut self) {
        self.close_all();
        // Display callbacks normally drain first; after the owner is destroyed its atlas is gone.
        let _ = self.take_released_images();
    }
}

#[cfg(test)]
mod tests;
