use super::*;
use std::sync::atomic::AtomicUsize;
struct FakeIo {
    stopped: mpsc::Sender<()>,
    completed: mpsc::Receiver<Result<(), String>>,
    writes: mpsc::Sender<Vec<u8>>,
    fail_io: Arc<AtomicUsize>,
    dropped: Arc<AtomicUsize>,
}
impl ProcessIo for FakeIo {
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        if self.fail_io.load(Ordering::SeqCst) == 1 {
            return Err("write failed".into());
        }
        self.writes
            .send(bytes.to_vec())
            .map_err(|error| error.to_string())
    }
    fn resize(&mut self, _: TerminalSize) -> Result<(), String> {
        if self.fail_io.load(Ordering::SeqCst) == 2 {
            return Err("resize failed".into());
        }
        Ok(())
    }
    fn stop_signal(&self) -> Arc<dyn Fn() + Send + Sync> {
        let sender = self.stopped.clone();
        Arc::new(move || {
            let _ = sender.send(());
        })
    }
    fn wait_for_exit(&mut self, timeout: Duration) -> Result<bool, String> {
        match self.completed.recv_timeout(timeout) {
            Ok(result) => result.map(|()| true),
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(false),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("cleanup confirmation disconnected".into())
            }
        }
    }
}
impl Drop for FakeIo {
    fn drop(&mut self) {
        self.dropped.fetch_add(1, Ordering::SeqCst);
    }
}
struct Control {
    events: Option<mpsc::Sender<PtyEvent>>,
    complete: mpsc::Sender<Result<(), String>>,
    stopped: mpsc::Receiver<()>,
    writes: mpsc::Receiver<Vec<u8>>,
    fail_io: Arc<AtomicUsize>,
    dropped: Arc<AtomicUsize>,
}
impl Control {
    fn finish(&mut self) {
        self.events.take();
        self.complete.send(Ok(())).unwrap();
    }
    fn output(&self, bytes: &[u8]) {
        self.events
            .as_ref()
            .unwrap()
            .send(PtyEvent::Output(bytes.to_vec()))
            .unwrap();
    }
    fn wait_stopped(&self) {
        self.stopped.recv_timeout(Duration::from_secs(3)).unwrap();
    }
}
fn fake() -> (LaunchResources, Control) {
    let (events, receiver) = mpsc::channel();
    let (complete, completed) = mpsc::channel();
    let (stop, stopped) = mpsc::channel();
    let (writes, written) = mpsc::channel();
    let dropped = Arc::new(AtomicUsize::new(0));
    let fail_io = Arc::new(AtomicUsize::new(0));
    (
        (
            Box::new(FakeIo {
                stopped: stop,
                completed,
                writes,
                fail_io: fail_io.clone(),
                dropped: dropped.clone(),
            }),
            receiver,
        ),
        Control {
            events: Some(events),
            complete,
            stopped,
            writes: written,
            fail_io,
            dropped,
        },
    )
}
struct Sink {
    sender: mpsc::Sender<RunEvent>,
    closed: Arc<AtomicBool>,
}
impl RunEventSink for Sink {
    fn send(&self, event: RunEvent) -> bool {
        !self.is_closed() && self.sender.send(event).is_ok()
    }
    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}
fn sink() -> (Arc<Sink>, mpsc::Receiver<RunEvent>) {
    let (sender, receiver) = mpsc::channel();
    (
        Arc::new(Sink {
            sender,
            closed: Arc::default(),
        }),
        receiver,
    )
}
pub(crate) fn event_channel() -> (Events, mpsc::Receiver<RunEvent>) {
    let (sink, receiver) = sink();
    (
        Events {
            run: RunId::allocate().unwrap(),
            sink,
            stop: Arc::default(),
        },
        receiver,
    )
}
fn request(directory: &std::path::Path) -> LaunchRequest {
    LaunchRequest {
        directory: directory.into(),
        size: TerminalSize::new(80, 24),
    }
}
fn receive(events: &mpsc::Receiver<RunEvent>) -> RunEventKind {
    events.recv_timeout(Duration::from_secs(3)).unwrap().kind
}
fn start(
    runtime: &PiRuntime,
    directory: &std::path::Path,
    resource: LaunchResources,
) -> (PiRun, mpsc::Receiver<RunEvent>) {
    let (sink, events) = sink();
    (
        runtime
            .start_with_launcher(request(directory), sink, |_, _| Ok(resource))
            .unwrap(),
        events,
    )
}
fn assert_busy(runtime: &PiRuntime, directory: &std::path::Path) {
    let (sink, events) = sink();
    let mut run = runtime
        .start_with_launcher(request(directory), sink, |_, _| {
            panic!("occupied directory launched")
        })
        .unwrap();
    assert!(matches!(
        receive(&events),
        RunEventKind::StartFailed(RuntimeError::DirectoryBusy)
    ));
    run.request_stop();
    assert!(matches!(receive(&events), RunEventKind::Cleaned));
}
#[test]
fn natural_exit_retains_lease_across_instances_and_alias_until_confirmed() {
    let directory = tempfile::tempdir().unwrap();
    let other = PiRuntime::new().unwrap();
    let (resources, mut control) = fake();
    let (mut run, events) = start(&PiRuntime::new().unwrap(), directory.path(), resources);
    assert!(matches!(receive(&events), RunEventKind::Started));
    control.output(b"final");
    control
        .events
        .as_ref()
        .unwrap()
        .send(PtyEvent::Exited(crate::ExitStatus {
            exit_code: 3,
            success: false,
            signal: Some("TERM".into()),
        }))
        .unwrap();
    control.finish();
    assert!(matches!(receive(&events), RunEventKind::Output(bytes) if bytes == b"final"));
    assert!(
        matches!(receive(&events), RunEventKind::Exited(status) if status.exit_code == 3 && status.signal.as_deref() == Some("TERM"))
    );
    assert_busy(&other, directory.path());
    #[cfg(unix)]
    {
        let alias = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(directory.path(), alias.path().join("alias")).unwrap();
        assert_busy(&other, &alias.path().join("alias"));
    }
    run.request_stop();
    assert!(matches!(receive(&events), RunEventKind::Cleaned));
    DirectoryLease::acquire(directory.path())
        .unwrap()
        .release_confirmed();
    assert_eq!(control.dropped.load(Ordering::SeqCst), 1);
}
#[test]
fn late_launch_after_stop_reclaims_resources_and_keeps_directory_until_join() {
    let directory = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (resource, mut control) = fake();
    let (entered, entry) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let (sink, events) = sink();
    let mut run = runtime
        .start_with_launcher(request(directory.path()), sink, move |_, _| {
            entered.send(()).unwrap();
            released.recv().unwrap();
            Ok(resource)
        })
        .unwrap();
    entry.recv_timeout(Duration::from_secs(3)).unwrap();
    run.request_stop();
    assert_busy(&PiRuntime::new().unwrap(), directory.path());
    release.send(()).unwrap();
    assert!(matches!(receive(&events), RunEventKind::Started));
    control.wait_stopped();
    control.finish();
    assert!(matches!(receive(&events), RunEventKind::Cleaned));
}
#[test]
fn cleanup_failure_and_disconnected_output_never_imply_success() {
    let directory = tempfile::tempdir().unwrap();
    let (resource, mut control) = fake();
    let runtime = PiRuntime::new().unwrap();
    let (mut run, events) = start(&runtime, directory.path(), resource);
    assert!(matches!(receive(&events), RunEventKind::Started));
    run.request_stop();
    control.wait_stopped();
    control.events.take();
    control.complete.send(Err("reaping failed".into())).unwrap();
    assert!(matches!(
        receive(&events),
        RunEventKind::StopFailed(StopFailure::ConfirmationFailed(_))
    ));
    assert_busy(&PiRuntime::new().unwrap(), directory.path());
    assert!(events.try_recv().is_err());
    control.finish();
    assert!(matches!(receive(&events), RunEventKind::Cleaned));
}
#[test]
fn unknown_worker_and_failed_rollback_quarantine_across_instances() {
    for panic in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let runtime = PiRuntime::new().unwrap();
        let (entered, entry) = mpsc::channel();
        let (sink, events) = sink();
        let mut run =
            runtime
                .start_with_launcher(request(directory.path()), sink, move |_, _| {
                    entered.send(()).unwrap();
                    assert!(!panic, "injected worker panic");
                    Err(crate::launch::PiLaunchError::Spawn(
                        crate::pty::PtyError::CleanupUnconfirmed("rollback".into()),
                    )
                    .into())
                })
                .unwrap();
        entry.recv_timeout(Duration::from_secs(3)).unwrap();
        if !panic {
            assert!(matches!(
                receive(&events),
                RunEventKind::StartFailed(RuntimeError::CleanupUnconfirmed(_))
            ));
        }
        run.request_stop();
        assert!(matches!(
            receive(&events),
            RunEventKind::StopFailed(StopFailure::CleanupUnconfirmed(_))
        ));
        assert_busy(&PiRuntime::new().unwrap(), directory.path());
    }
}
#[test]
fn lost_reaper_quarantines_even_after_late_worker_success() {
    let directory = tempfile::tempdir().unwrap();
    let (resource, mut control) = fake();
    let (mut run, events) = start(&PiRuntime::new().unwrap(), directory.path(), resource);
    assert!(matches!(receive(&events), RunEventKind::Started));
    let (sender, receiver) = mpsc::channel();
    drop(receiver);
    run.cleanup = sender;
    run.request_stop();
    control.wait_stopped();
    assert!(matches!(
        receive(&events),
        RunEventKind::StopFailed(StopFailure::CleanupUnconfirmed(_))
    ));
    control.finish();
    assert_busy(&PiRuntime::new().unwrap(), directory.path());
}
#[test]
fn closed_consumer_stops_silent_process_and_still_reaps() {
    let directory = tempfile::tempdir().unwrap();
    let (resource, mut control) = fake();
    let (sink, events) = sink();
    let runtime = PiRuntime::new().unwrap();
    let mut run = runtime
        .start_with_launcher(request(directory.path()), sink.clone(), |_, _| Ok(resource))
        .unwrap();
    assert!(matches!(receive(&events), RunEventKind::Started));
    sink.closed.store(true, Ordering::Release);
    control.wait_stopped();
    assert_busy(&PiRuntime::new().unwrap(), directory.path());
    control.finish();
    // Re-open this test sink solely to observe the join receipt.
    sink.closed.store(false, Ordering::Release);
    run.request_stop();
    assert!(matches!(receive(&events), RunEventKind::Cleaned));
}
#[test]
fn read_write_resize_errors_keep_worker_until_explicit_cleanup() {
    for operation in [IoOperation::Read, IoOperation::Write, IoOperation::Resize] {
        let directory = tempfile::tempdir().unwrap();
        let (resource, mut control) = fake();
        let (mut run, events) = start(&PiRuntime::new().unwrap(), directory.path(), resource);
        assert!(matches!(receive(&events), RunEventKind::Started));
        match operation {
            IoOperation::Read => control
                .events
                .as_ref()
                .unwrap()
                .send(PtyEvent::ReadFailed("read".into()))
                .unwrap(),
            IoOperation::Write => {
                control.fail_io.store(1, Ordering::SeqCst);
                run.write_all(b"input").unwrap();
            }
            IoOperation::Resize => {
                control.fail_io.store(2, Ordering::SeqCst);
                run.resize(TerminalSize::new(40, 3)).unwrap();
            }
        }
        assert!(
            matches!(receive(&events), RunEventKind::IoFailed {operation: actual,..} if actual == operation)
        );
        run.request_stop();
        control.wait_stopped();
        control.finish();
        assert!(matches!(receive(&events), RunEventKind::Cleaned));
    }
}
#[test]
fn fake_disconnected_completion_is_not_success() {
    let ((mut process, _), control) = fake();
    drop(control);
    assert!(process.wait_for_exit(Duration::ZERO).is_err());
}
struct BlockingWrite {
    inner: Box<dyn ProcessIo>,
    entered: mpsc::Sender<()>,
    release: mpsc::Receiver<()>,
}
impl ProcessIo for BlockingWrite {
    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.entered.send(()).unwrap();
        self.release.recv().unwrap();
        self.inner.write_all(bytes)
    }
    fn resize(&mut self, size: TerminalSize) -> Result<(), String> {
        self.inner.resize(size)
    }
    fn stop_signal(&self) -> Arc<dyn Fn() + Send + Sync> {
        self.inner.stop_signal()
    }
    fn wait_for_exit(&mut self, timeout: Duration) -> Result<bool, String> {
        self.inner.wait_for_exit(timeout)
    }
}
#[test]
fn blocked_write_does_not_block_stop_and_all_resources_are_joined_after_release() {
    let directory = tempfile::tempdir().unwrap();
    let ((inner, output), mut control) = fake();
    let (entered, entry) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let resource = (
        Box::new(BlockingWrite {
            inner,
            entered,
            release: released,
        }) as Box<dyn ProcessIo>,
        output,
    );
    let (mut run, events) = start(&PiRuntime::new().unwrap(), directory.path(), resource);
    assert!(matches!(receive(&events), RunEventKind::Started));
    run.write_all(b"blocked").unwrap();
    entry.recv_timeout(Duration::from_secs(3)).unwrap();
    run.request_stop();
    control.wait_stopped();
    assert_busy(&PiRuntime::new().unwrap(), directory.path());
    release.send(()).unwrap();
    assert_eq!(
        control.writes.recv_timeout(Duration::from_secs(3)).unwrap(),
        b"blocked"
    );
    control.finish();
    assert!(matches!(receive(&events), RunEventKind::Cleaned));
}

#[test]
fn consumer_closed_before_worker_starts_cancels_without_acquiring_resources() {
    let directory = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (sink, events) = sink();
    sink.closed.store(true, Ordering::Release);
    let mut run = runtime
        .start_with_launcher(request(directory.path()), sink, |_, _| {
            panic!("cancelled launch executed")
        })
        .unwrap();
    run.request_stop();
    // The closed sink intentionally receives nothing; inspect the process-wide reservation.
    assert!(events.try_recv().is_err());
    DirectoryLease::acquire(directory.path())
        .unwrap()
        .release_confirmed();
}
struct FailingSink(mpsc::Sender<RunEvent>);
impl RunEventSink for FailingSink {
    fn send(&self, event: RunEvent) -> bool {
        let accepted = !matches!(event.kind, RunEventKind::Started);
        self.0.send(event).unwrap();
        accepted
    }
    fn is_closed(&self) -> bool {
        false
    }
}
#[test]
fn failed_event_delivery_requests_stop_even_when_is_closed_is_false() {
    let directory = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (resource, mut control) = fake();
    let (sender, events) = mpsc::channel();
    let mut run = runtime
        .start_with_launcher(
            request(directory.path()),
            Arc::new(FailingSink(sender)),
            |_, _| Ok(resource),
        )
        .unwrap();
    assert!(matches!(receive(&events), RunEventKind::Started));
    control.wait_stopped();
    run.request_stop();
    control.finish();
    assert!(matches!(receive(&events), RunEventKind::Cleaned));
}
#[test]
fn disconnected_cleanup_confirmation_does_not_send_cleaned_or_release_directory() {
    let directory = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (resource, control) = fake();
    let (mut run, events) = start(&runtime, directory.path(), resource);
    assert!(matches!(receive(&events), RunEventKind::Started));
    run.request_stop();
    control.wait_stopped();
    drop(control);
    assert!(matches!(
        receive(&events),
        RunEventKind::StopFailed(StopFailure::ConfirmationFailed(_))
    ));
    assert_busy(&PiRuntime::new().unwrap(), directory.path());
    assert!(events.try_recv().is_err());
    // The deliberately unconfirmable worker remains quarantined until this test process exits.
}
