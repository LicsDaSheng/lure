use std::time::{Duration, Instant};

use lure_pi_runtime::{
    LaunchRequest, PiRuntime, RunEvent, RunEventKind, RunEventSink, TerminalSize,
};
use std::sync::{Arc, mpsc};
struct Sink(mpsc::Sender<RunEventKind>);
impl RunEventSink for Sink {
    fn send(&self, event: RunEvent) -> bool {
        self.0.send(event.kind).is_ok()
    }
    fn is_closed(&self) -> bool {
        false
    }
}
fn wait_cleaned(events: &mpsc::Receiver<RunEventKind>) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match events
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .expect("确认真实 Pi 已回收")
        {
            RunEventKind::Cleaned => break,
            RunEventKind::StopFailed(error) => panic!("{error:?}"),
            _ => {}
        }
    }
}

#[test]
fn starts_the_installed_pi_tui_in_a_real_pty() {
    if std::env::var_os("LURE_RUN_REAL_PI_PTY").is_none() {
        eprintln!("跳过真实 Pi PTY 冒烟测试；设置 LURE_RUN_REAL_PI_PTY=1 启用");
        return;
    }

    let runtime = PiRuntime::new().expect("创建运行控制器");
    let (sender, events) = mpsc::channel();
    let mut process = runtime
        .start(
            LaunchRequest {
                directory: std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")),
                size: TerminalSize::new(100, 30),
            },
            Arc::new(Sink(sender)),
        )
        .expect("启动 Pi 运行任务");

    let deadline = Instant::now() + Duration::from_secs(15);
    let mut output = Vec::new();
    while Instant::now() < deadline && output.len() < 32 {
        match events.recv_timeout(Duration::from_millis(250)) {
            Ok(RunEventKind::Output(bytes)) => output.extend(bytes),
            Ok(RunEventKind::IoFailed { error: message, .. }) => {
                panic!("读取 Pi TUI 失败：{message}")
            }
            Ok(RunEventKind::Exited(status)) => {
                panic!("Pi 在产生 TUI 输出前退出：{status:?}")
            }
            Ok(RunEventKind::StartFailed(error)) => panic!("{error}"),
            _ => {}
        }
    }

    process.request_stop();
    wait_cleaned(&events);
    assert!(output.len() >= 32, "Pi TUI 没有产生足够的终端输出");
    assert!(output.contains(&0x1b), "Pi TUI 输出应包含 ANSI 转义序列");
}
