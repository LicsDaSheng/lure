use lure_pi_runtime::{
    LaunchRequest, PiRuntime, RunEvent, RunEventKind, RunEventSink, TerminalSize,
};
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
#[cfg(unix)]
#[test]
fn rpc_roundtrip_excludes_pty_and_releases_only_after_stop() {
    use std::{fs, os::unix::fs::PermissionsExt, process::Command};
    if std::env::var_os("LURE_RPC_TEST_CHILD").is_none() {
        let root = tempfile::tempdir().unwrap();
        let script = root.path().join("pi-rpc");
        fs::write(&script, "#!/bin/sh\n[ \"$1\" = --mode ] && [ \"$2\" = rpc ] || exit 9\nwhile IFS= read -r line; do printf '%s\\n' \"$line\"; done\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
        let result = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "rpc_roundtrip_excludes_pty_and_releases_only_after_stop",
                "--nocapture",
            ])
            .env("LURE_RPC_TEST_CHILD", "1")
            .env("LURE_PI_PATH", script)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (tx, rx) = mpsc::channel();
    let mut run = runtime
        .start_rpc(directory.path().into(), None, Arc::new(Sink(tx)))
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !matches!(
        rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap(),
        RunEventKind::Started
    ) {}
    let (tx2, rx2) = mpsc::channel();
    let mut terminal = runtime
        .start(
            LaunchRequest {
                directory: directory.path().into(),
                size: TerminalSize::new(80, 24),
            },
            Arc::new(Sink(tx2)),
        )
        .unwrap();
    assert!(matches!(
        rx2.recv_timeout(Duration::from_secs(3)).unwrap(),
        RunEventKind::StartFailed(_)
    ));
    terminal.request_stop();
    run.send_rpc(serde_json::json!({"type":"get_state","id":"hello","text":"中文\u{2028}内容"}))
        .unwrap();
    loop {
        if let RunEventKind::Rpc(value) = rx.recv_timeout(Duration::from_secs(3)).unwrap() {
            assert_eq!(value["text"], "中文\u{2028}内容");
            break;
        }
    }
    run.request_stop();
    while !matches!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        RunEventKind::Cleaned
    ) {}
    let (tx, rx) = mpsc::channel();
    let mut next = runtime
        .start_rpc(directory.path().into(), None, Arc::new(Sink(tx)))
        .unwrap();
    next.request_stop();
    while !matches!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        RunEventKind::Cleaned
    ) {}
}
