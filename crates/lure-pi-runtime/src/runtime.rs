use crate::{
    IoOperation, LaunchRequest, RunEvent, RunEventKind, RunEventSink, RunId, RuntimeError,
    StopFailure, TerminalSize,
};
use crate::{
    directory::DirectoryLease,
    env::SpawnEnvResolver,
    launch::PiLaunchPlan,
    pty::{PtyEvent, PtyProcess},
    reaper::{self, Cleanup, POLL_INTERVAL, WorkerCompletion},
};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

pub(crate) trait ProcessIo: Send {
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String>;
    fn resize(&mut self, size: TerminalSize) -> Result<(), String>;
    fn stop_signal(&self) -> Arc<dyn Fn() + Send + Sync>;
    fn wait_for_exit(&mut self, timeout: Duration) -> Result<bool, String>;
}
impl ProcessIo for PtyProcess {
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.write_all(bytes).map_err(|e| e.to_string())
    }
    fn resize(&mut self, size: TerminalSize) -> Result<(), String> {
        self.resize(size).map_err(|e| e.to_string())
    }
    fn stop_signal(&self) -> Arc<dyn Fn() + Send + Sync> {
        let handle = self.stop_handle();
        Arc::new(move || handle.request_stop())
    }
    fn wait_for_exit(&mut self, timeout: Duration) -> Result<bool, String> {
        self.wait_for_exit(timeout).map_err(|e| e.to_string())
    }
}
type LaunchResources = (Box<dyn ProcessIo>, mpsc::Receiver<PtyEvent>);
type StopSignal = Arc<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>>;
#[derive(Clone)]
pub(crate) struct Events {
    run: RunId,
    sink: Arc<dyn RunEventSink>,
    stop: Arc<AtomicBool>,
}
impl Events {
    pub(crate) fn send(&self, kind: RunEventKind) {
        if !self.sink.send(RunEvent {
            run: self.run,
            kind,
        }) {
            self.stop.store(true, Ordering::Release);
        }
    }
}
/// Environment cache and reaper, not a session registry or lifecycle model.
pub struct PiRuntime {
    resolver: Arc<SpawnEnvResolver>,
    cleanup: mpsc::Sender<Cleanup>,
}
impl PiRuntime {
    /// Create background cleanup control, without querying environment or starting Pi.
    /// # Errors
    /// Fails if the cleanup thread cannot be created.
    pub fn new() -> Result<Self, RuntimeError> {
        Ok(Self {
            resolver: Arc::new(SpawnEnvResolver::new()),
            cleanup: reaper::start()?,
        })
    }
    /// Enqueue a launch; directory validation, reservation and environment work run off-thread.
    /// # Errors
    /// Only identity exhaustion or failure to create the worker is synchronous.
    pub fn start(
        &self,
        request: LaunchRequest,
        sink: Arc<dyn RunEventSink>,
    ) -> Result<PiRun, RuntimeError> {
        let resolver = self.resolver.clone();
        self.start_with_launcher(request, sink, move |directory, size| {
            PiLaunchPlan::prepare(&directory, size, &resolver)?
                .launch()
                .map(|(process, events)| (Box::new(process) as Box<dyn ProcessIo>, events))
                .map_err(Into::into)
        })
    }
    fn start_with_launcher(
        &self,
        request: LaunchRequest,
        sink: Arc<dyn RunEventSink>,
        launch: impl FnOnce(PathBuf, TerminalSize) -> Result<LaunchResources, RuntimeError>
        + Send
        + 'static,
    ) -> Result<PiRun, RuntimeError> {
        let run = RunId::allocate()?;
        let stop = Arc::new(AtomicBool::new(false));
        let events = Events {
            run,
            sink,
            stop: stop.clone(),
        };
        let worker_events = events.clone();
        let process_stop: StopSignal = Arc::default();
        let worker_stop = process_stop.clone();
        let (commands, receiver) = mpsc::channel();
        let worker = thread::Builder::new()
            .name(format!("lure-run-{run:?}"))
            .spawn(move || {
                let mut completion = WorkerCompletion {
                    result: Ok(()),
                    lease: None,
                };
                if worker_events.stop.load(Ordering::Acquire) || worker_events.sink.is_closed() {
                    return completion;
                }
                let lease = match DirectoryLease::acquire(&request.directory) {
                    Ok(lease) => lease,
                    Err(error) => {
                        worker_events.send(RunEventKind::StartFailed(error));
                        return completion;
                    }
                };
                let directory = lease.path.clone();
                completion.lease = Some(lease);
                if worker_events.stop.load(Ordering::Acquire) || worker_events.sink.is_closed() {
                    return completion;
                }
                match launch(directory, request.size) {
                    Ok((process, output)) => {
                        run_process(process, &output, &receiver, &worker_events, &worker_stop);
                    }
                    Err(error) => {
                        if matches!(error, RuntimeError::CleanupUnconfirmed(_)) {
                            completion.result =
                                Err(RuntimeError::CleanupUnconfirmed(error.to_string()));
                        }
                        worker_events.send(RunEventKind::StartFailed(error));
                    }
                }
                completion
            })
            .map_err(|e| RuntimeError::WorkerUnavailable(e.to_string()))?;
        Ok(PiRun {
            events,
            process_stop,
            commands,
            worker: Some(worker),
            cleanup: self.cleanup.clone(),
        })
    }
}
pub(crate) enum Command {
    Write(Vec<u8>),
    Resize(TerminalSize),
}
/// Owns one attempt until explicitly stopped or dropped. Stop/Drop do not wait.
pub struct PiRun {
    events: Events,
    process_stop: StopSignal,
    commands: mpsc::Sender<Command>,
    worker: Option<thread::JoinHandle<WorkerCompletion>>,
    cleanup: mpsc::Sender<Cleanup>,
}
impl PiRun {
    #[must_use]
    pub fn id(&self) -> RunId {
        self.events.run
    }
    /// Enqueue bytes; actual I/O errors arrive as events.
    /// # Errors
    /// Returns an error if the worker command channel has closed.
    pub fn write_all(&mut self, bytes: &[u8]) -> Result<(), RuntimeError> {
        self.commands
            .send(Command::Write(bytes.to_vec()))
            .map_err(|_| RuntimeError::CommandChannelClosed)
    }
    /// Enqueue a grid change; success does not mean the OS resize is complete.
    /// # Errors
    /// Returns an error if the worker command channel has closed.
    pub fn resize(&mut self, size: TerminalSize) -> Result<(), RuntimeError> {
        self.commands
            .send(Command::Resize(size))
            .map_err(|_| RuntimeError::CommandChannelClosed)
    }
    /// Idempotent independent stop signal and transfer of worker ownership to the reaper.
    pub fn request_stop(&mut self) {
        let started = Instant::now();
        self.events.stop.store(true, Ordering::Release);
        if let Ok(signal) = self.process_stop.lock()
            && let Some(signal) = signal.as_ref()
        {
            signal();
        }
        if let Some(worker) = self.worker.take()
            && self
                .cleanup
                .send(Cleanup {
                    worker,
                    events: self.events.clone(),
                    started,
                    timed_out: false,
                })
                .is_err()
        {
            // Dropping a detached JoinHandle never releases its conservative lease.
            self.events
                .send(RunEventKind::StopFailed(StopFailure::CleanupUnconfirmed(
                    RuntimeError::WorkerUnavailable("回收任务不可用".into()),
                )));
        }
    }
}
impl Drop for PiRun {
    fn drop(&mut self) {
        self.request_stop();
    }
}

fn run_process(
    mut process: Box<dyn ProcessIo>,
    output: &mpsc::Receiver<PtyEvent>,
    commands: &mpsc::Receiver<Command>,
    events: &Events,
    process_stop: &StopSignal,
) {
    let stop = process.stop_signal();
    if let Ok(mut signal) = process_stop.lock() {
        *signal = Some(stop.clone());
    }
    events.send(RunEventKind::Started);
    let mut stopping = false;
    loop {
        if (events.stop.load(Ordering::Acquire) || events.sink.is_closed()) && !stopping {
            stop();
            stopping = true;
        }
        if !stopping {
            for command in commands.try_iter().take(64) {
                let (result, operation) = match command {
                    Command::Write(bytes) => (process.write_all(&bytes), IoOperation::Write),
                    Command::Resize(size) => (process.resize(size), IoOperation::Resize),
                };
                if let Err(error) = result {
                    events.send(RunEventKind::IoFailed {
                        operation,
                        error: RuntimeError::Io(error),
                    });
                }
            }
        }
        match output.recv_timeout(POLL_INTERVAL) {
            Ok(event) => events.send(match event {
                PtyEvent::Output(bytes) => RunEventKind::Output(bytes),
                PtyEvent::Exited(status) => RunEventKind::Exited(status),
                PtyEvent::ReadFailed(error) => RunEventKind::IoFailed {
                    operation: IoOperation::Read,
                    error: RuntimeError::Io(error),
                },
            }),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    // EOF is not proof of child, reader and waiter termination.
    let mut reported = false;
    loop {
        match process.wait_for_exit(POLL_INTERVAL) {
            Ok(true) => break,
            Ok(false) => {}
            Err(error) => {
                if !reported {
                    events.send(RunEventKind::StopFailed(StopFailure::ConfirmationFailed(
                        RuntimeError::CleanupUnconfirmed(error),
                    )));
                    reported = true;
                }
                thread::sleep(POLL_INTERVAL);
            }
        }
    }
}
#[cfg(test)]
pub(crate) mod tests;
