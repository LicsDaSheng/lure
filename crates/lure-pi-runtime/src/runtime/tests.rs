use super::*;
use std::time::Duration;
struct Sink(mpsc::Sender<RunEvent>);
impl RunEventSink for Sink {
    fn send(&self, event: RunEvent) -> bool {
        self.0.send(event).is_ok()
    }
    fn is_closed(&self) -> bool {
        false
    }
}
pub(crate) fn event_channel() -> (Events, mpsc::Receiver<RunEvent>) {
    let (sender, receiver) = mpsc::channel();
    (
        Events {
            run: RunId::allocate().unwrap(),
            sink: Arc::new(Sink(sender)),
            stop: Arc::default(),
        },
        receiver,
    )
}
#[test]
fn consumer_loss_requests_stop_without_releasing_ownership() {
    let (events, receiver) = event_channel();
    drop(receiver);
    events.send(RunEventKind::Started);
    assert!(events.is_stopped());
}
#[test]
fn oversized_rpc_is_rejected_before_enqueue() {
    let (events, _) = event_channel();
    let (commands, receiver) = mpsc::sync_channel(8);
    let (cleanup, _) = mpsc::channel();
    let mut run = PiRun {
        events,
        commands,
        worker: None,
        cleanup,
    };
    assert!(
        run.send_rpc(serde_json::json!({"type":"prompt", "message":"x".repeat(16 * 1024 * 1024)}))
            .is_err()
    );
    assert!(receiver.try_recv().is_err());
    run.send_rpc(serde_json::json!({"type":"get_state"}))
        .unwrap();
    assert!(matches!(receiver.recv().unwrap(), Command::Rpc(_)));
    drop(receiver);
    assert!(matches!(
        run.send_rpc(serde_json::json!({"type":"abort"})),
        Err(RuntimeError::CommandChannelClosed)
    ));
}
#[test]
fn invalid_directory_reports_failure_and_requires_explicit_cleanup() {
    let root = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (sender, receiver) = mpsc::channel();
    let mut run = runtime
        .start_rpc(root.path().join("missing"), None, Arc::new(Sink(sender)))
        .unwrap();
    assert!(matches!(
        receiver.recv_timeout(Duration::from_secs(3)).unwrap().kind,
        RunEventKind::StartFailed(RuntimeError::Directory(_))
    ));
    assert!(receiver.try_recv().is_err());
    run.request_stop();
    run.request_stop();
    assert!(matches!(
        receiver.recv_timeout(Duration::from_secs(3)).unwrap().kind,
        RunEventKind::Cleaned
    ));
}
