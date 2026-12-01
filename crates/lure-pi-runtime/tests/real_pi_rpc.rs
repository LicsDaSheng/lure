//! 显式启用的协议握手冒烟；不发送 prompt，不产生模型调用。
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
fn installed_pi_rpc_handshake_and_cleanup() {
    if std::env::var_os("LURE_RUN_REAL_PI_RPC").is_none() {
        eprintln!("设置 LURE_RUN_REAL_PI_RPC=1 启用真实 Pi RPC 握手测试");
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (sender, events) = mpsc::channel();
    let mut run = runtime
        .start_rpc(
            directory.path().into(),
            Some(directory.path().join("session.jsonl")),
            Arc::new(Sink(sender)),
        )
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut replies = std::collections::BTreeSet::new();
    while replies.len() < 2 {
        match events
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap()
        {
            RunEventKind::Started => {
                for command in ["get_state", "get_messages"] {
                    run.send_rpc(serde_json::json!({"type":command,"id":command}))
                        .unwrap();
                }
            }
            RunEventKind::Rpc(value) if value["type"] == "response" => {
                assert_eq!(value["success"], true);
                replies.insert(value["command"].as_str().unwrap().to_string());
            }
            RunEventKind::StartFailed(error) | RunEventKind::IoFailed { error, .. } => {
                panic!("{error}")
            }
            RunEventKind::Exited(status) => panic!("握手前退出：{status:?}"),
            _ => {}
        }
    }
    run.request_stop();
    while !matches!(
        events.recv_timeout(Duration::from_secs(5)).unwrap(),
        RunEventKind::Cleaned
    ) {}
}

#[test]
fn installed_pi_new_switch_and_restore_without_model() {
    use serde_json::{Value, json};
    if std::env::var_os("LURE_RUN_REAL_PI_RPC").is_none() {
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let project = directory.path().canonicalize().unwrap();
    let seed = project.join("seed.jsonl");
    let sid = "00000000-0000-4000-8000-000000000001";
    std::fs::write(&seed, format!("{}\n{}\n",
        json!({"type":"session","version":3,"id":sid,"timestamp":"2026-01-01T00:00:00.000Z","cwd":project}),
        json!({"type":"message","id":"00000001","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"隔离协议测试，不调用模型"}],"timestamp":1_767_225_601_000_i64}})
    )).unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (sender, events) = mpsc::channel();
    let mut run = runtime
        .start_rpc(project, Some(seed.clone()), Arc::new(Sink(sender)))
        .unwrap();
    loop {
        match events.recv_timeout(Duration::from_secs(20)).unwrap() {
            RunEventKind::Started => break,
            RunEventKind::StartFailed(error) => panic!("{error}"),
            _ => {}
        }
    }
    let mut sequence = 0;
    let mut request = |mut command: Value| {
        sequence += 1;
        let id = format!("test-{sequence}");
        command["id"] = json!(id);
        run.send_rpc(command).unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let event = events
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap();
            if let RunEventKind::Rpc(value) = event {
                if value["type"] == "extension_ui_request" {
                    assert!(
                        !["confirm", "select", "input", "editor"]
                            .contains(&value["method"].as_str().unwrap_or("")),
                        "测试不自动批准扩展交互：{value}"
                    );
                }
                if value["type"] == "response" && value["id"] == id {
                    assert_eq!(value["success"], true, "{value}");
                    break value["data"].clone();
                }
            }
        }
    };
    assert_eq!(request(json!({"type":"get_state"}))["sessionId"], sid);
    assert_eq!(request(json!({"type":"new_session"}))["cancelled"], false);
    assert_ne!(request(json!({"type":"get_state"}))["sessionId"], sid);
    assert_eq!(
        request(json!({"type":"switch_session","sessionPath":seed}))["cancelled"],
        false
    );
    assert_eq!(request(json!({"type":"get_state"}))["sessionId"], sid);
    assert_eq!(
        request(json!({"type":"get_messages"}))["messages"][0]["content"][0]["text"],
        "隔离协议测试，不调用模型"
    );
    run.request_stop();
    while !matches!(
        events.recv_timeout(Duration::from_secs(5)).unwrap(),
        RunEventKind::Cleaned
    ) {}
}
