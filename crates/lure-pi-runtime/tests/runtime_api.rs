//! 隔离的 RPC 子进程验证公开 API；不访问模型服务。
#![cfg(unix)]
use lure_pi_runtime::{PiRuntime, RunEvent, RunEventKind, RunEventSink};
use std::{
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
struct Sink(mpsc::Sender<RunEvent>);
impl RunEventSink for Sink {
    fn send(&self, event: RunEvent) -> bool {
        self.0.send(event).is_ok()
    }
    fn is_closed(&self) -> bool {
        false
    }
}
#[test]
fn public_runtime_routes_rpc_final_output_exit_and_cleanup() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let script = directory.path().join("pi");
    std::fs::write(&script, "#!/bin/sh\n[ \"$1\" = --mode ] && [ \"$2\" = rpc ] || exit 9\nIFS= read -r line\nprintf '%s\\n' \"$line\"\nprintf '{\"type\":\"final\"}\\n'\nexit 7\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "runtime_child_driver", "--nocapture"])
        .env("LURE_RUNTIME_TEST_DRIVER", directory.path())
        .env("LURE_PI_PATH", &script)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
}
#[test]
fn runtime_child_driver() {
    let Some(directory) = std::env::var_os("LURE_RUNTIME_TEST_DRIVER") else {
        return;
    };
    let runtime = PiRuntime::new().unwrap();
    let mut previous = None;
    for _ in 0..2 {
        let (sender, events) = mpsc::channel();
        let mut run = runtime
            .start_rpc(directory.clone().into(), None, Arc::new(Sink(sender)))
            .unwrap();
        assert_ne!(Some(run.id()), previous);
        previous = Some(run.id());
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut records = Vec::new();
        let mut exited = false;
        loop {
            let event = events
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap();
            assert_eq!(event.run, run.id());
            match event.kind {
                RunEventKind::Started => run
                    .send_rpc(serde_json::json!({"type":"get_state", "id":"hello"}))
                    .unwrap(),
                RunEventKind::Rpc(record) => records.push(record),
                RunEventKind::Exited(status) => {
                    assert_eq!(status.exit_code, 7);
                    assert_eq!(records.len(), 2);
                    assert_eq!(records[0]["id"], "hello");
                    assert_eq!(records[1]["type"], "final");
                    exited = true;
                    run.request_stop();
                }
                RunEventKind::Cleaned => {
                    assert!(exited);
                    break;
                }
                other => panic!("意外事件：{other:?}"),
            }
        }
    }
}
