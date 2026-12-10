//! 真实 Pi RPC 冒烟测试，不发送模型请求。
use lure_pi_runtime::{PiRuntime, RunEvent, RunEventKind, RunEventSink};
use std::{
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
struct Sink(mpsc::Sender<RunEventKind>);
impl RunEventSink for Sink {
    fn send(&self, event: RunEvent) -> bool {
        self.0.send(event.kind).is_ok()
    }
    fn is_closed(&self) -> bool {
        false
    }
}
#[test]
#[ignore = "需要本机 Pi；显式运行，不发送模型请求"]
fn starts_installed_pi_in_rpc_mode() {
    let runtime = PiRuntime::new().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let (sender, events) = mpsc::channel();
    let mut run = runtime
        .start_rpc(directory.path().into(), None, Arc::new(Sink(sender)))
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        match events
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap()
        {
            RunEventKind::Started => run
                .send_rpc(serde_json::json!({"type":"get_state", "id":"smoke"}))
                .unwrap(),
            RunEventKind::Rpc(value) if value["id"] == "smoke" => {
                assert_eq!(value["success"], true);
                break;
            }
            RunEventKind::StartFailed(error) | RunEventKind::IoFailed { error, .. } => {
                panic!("{error}")
            }
            RunEventKind::Exited(status) => panic!("Pi 提前退出：{status:?}"),
            _ => {}
        }
    }
    run.request_stop();
    loop {
        match events.recv_timeout(Duration::from_secs(5)).unwrap() {
            RunEventKind::Cleaned => break,
            RunEventKind::StopFailed(error) => panic!("{error:?}"),
            _ => {}
        }
    }
}
