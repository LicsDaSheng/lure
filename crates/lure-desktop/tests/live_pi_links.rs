//! 用真实运行的 Pi 进程验证链接通道。
//!
//! 默认跳过；设置 `LURE_RUN_LIVE_PI_LINKS=1` 启用。该用例在 PTY 中启动真实
//! Pi，喂一轮工具调用，再从终端网格上取链接，确认「路径可点」在真实输出上成立。

use std::time::{Duration, Instant};

use lure_desktop::links::LinkKind;
use lure_desktop::terminal::TerminalGrid;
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
fn live_pi_tool_card_path_becomes_a_clickable_link() {
    if std::env::var_os("LURE_RUN_LIVE_PI_LINKS").is_none() {
        eprintln!("跳过真实 Pi 链接冒烟测试；设置 LURE_RUN_LIVE_PI_LINKS=1 启用");
        return;
    }

    let runtime = PiRuntime::new().expect("创建运行控制器");
    let (sender, events) = mpsc::channel();
    let mut process = runtime
        .start(
            LaunchRequest {
                directory: std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")),
                size: TerminalSize::new(120, 40),
            },
            Arc::new(Sink(sender)),
        )
        .expect("启动 Pi 运行任务");

    let mut grid = TerminalGrid::new(40, 120);

    // 排空启动画面。
    let settle = Instant::now() + Duration::from_secs(6);
    while Instant::now() < settle {
        if let Ok(RunEventKind::Output(bytes)) = events.recv_timeout(Duration::from_millis(200)) {
            grid.process(&bytes);
            for response in grid.take_responses() {
                process.write_all(response.as_bytes()).unwrap();
            }
        }
    }

    process
        .write_all(b"read the file crates/lure-desktop/src/platform/opener.rs\r")
        .expect("应能向 Pi 输入");

    // 工具卡片里的路径是纯文本；输入行也会被识别，因此必须等工具真正执行完，
    // 并在「以卡片标记开头」的行上断言，才证明纯文本路径通道有效。
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut found = None;
    while Instant::now() < deadline {
        match events.recv_timeout(Duration::from_millis(300)) {
            Ok(RunEventKind::Output(bytes)) => {
                grid.process(&bytes);
                for response in grid.take_responses() {
                    process.write_all(response.as_bytes()).unwrap();
                }
                let lines = grid.lines();
                found = grid.visible_links().into_iter().find(|link| {
                    link.uri
                        .contains("crates/lure-desktop/src/platform/opener.rs")
                        && lines.get(usize::from(link.row)).is_some_and(|line| {
                            let text = line.text();
                            // 只接受 Read 工具卡片，不把用户输入或助手复述当作成功。
                            let card = text.trim_start();
                            (card.starts_with('✓') || card.starts_with('✔'))
                                && card.contains("Read")
                        })
                });
                if found.is_some() {
                    break;
                }
            }
            Ok(RunEventKind::Exited(status)) => panic!("Pi 提前退出：{status:?}"),
            Ok(RunEventKind::IoFailed { error: message, .. }) => panic!("PTY 读取失败：{message}"),
            Ok(RunEventKind::StartFailed(error)) => panic!("{error}"),
            _ => {}
        }
    }

    process.request_stop();
    wait_cleaned(&events);
    // 网络不可用时 Pi 无法完成工具调用；这属于外部条件而非链接通道缺陷。
    let screen: String = grid
        .lines()
        .iter()
        .map(lure_desktop::terminal::TerminalLine::text)
        .collect();
    if screen.contains("Connect Timeout")
        || screen.contains("fetch failed")
        || screen.contains("ENOTFOUND")
    {
        eprintln!("跳过：当前网络无法连接模型服务，未能触发工具卡片");
        return;
    }
    let Some(link) = found else {
        // 诊断：打印最终可见屏幕，便于判断是 Pi 未完成还是识别遗漏。
        for (index, line) in grid.lines().iter().enumerate() {
            let text = line.text();
            if !text.trim().is_empty() {
                eprintln!("{index:3}: {}", text.trim_end());
            }
        }
        panic!("真实 Pi 的 Read 卡片里应能识别出路径链接");
    };
    // 打印命中行，确认链接来自工具卡片而不是其他位置。
    let lines = grid.lines();
    if let Some(line) = lines.get(usize::from(link.row)) {
        eprintln!("命中的可见行：{:?}", line.text().trim_end());
    }
    eprintln!("识别出的链接：{link:?}");
    assert!(
        link.uri
            .contains("crates/lure-desktop/src/platform/opener.rs"),
        "识别结果应指向卡片路径：{link:?}"
    );
    assert_eq!(link.kind, LinkKind::Path, "纯文本路径应标记为 Path 类型");
    assert!(
        grid.link_at((link.row, link.column)).is_some(),
        "该单元格必须可命中"
    );
}
