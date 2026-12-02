//! 通过真实子进程与桌面 IPC 验证 PTY/RPC 互斥；真实 Pi 测试不发送 prompt。
use super::*;
use std::{
    fs,
    os::unix::{fs::PermissionsExt, fs::symlink},
    path::Path,
    process::Command,
    time::Instant,
};

fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

fn isolated_child(test: &str, real: bool) {
    let root = tempfile::tempdir().unwrap();
    let executable = root.path().join("pi-mode-test");
    let log = root.path().join("pids");
    let overlap = root.path().join("overlap");
    let program = if real {
        let pi = std::env::var_os("LURE_REAL_PI_PATH").expect("真实测试需要指定 Pi 可执行文件");
        format!(
            "exec {} --agent-dir {} --no-session --no-extensions --no-skills --no-prompt-templates --no-themes \"$@\"\n",
            quote(Path::new(&pi)),
            quote(&root.path().join("agent"))
        )
    } else {
        "if [ \"$mode\" = pty ]; then printf '\\033[36mready\\033[0m\\n'; fi\nwhile IFS= read -r line; do printf '%s\\n' \"$line\"; done\n".into()
    };
    fs::write(
        &executable,
        format!(
            "#!/bin/sh\nmode=pty\n[ \"$1\" = --mode ] && mode=rpc\nif [ -f {log} ]; then\n while read -r pid previous; do\n  if kill -0 \"$pid\" 2>/dev/null; then echo \"$pid $$\" >> {overlap}; fi\n done < {log}\nfi\nprintf '%s %s\\n' \"$$\" \"$mode\" >> {log}\n{program}",
            log = quote(&log), overlap = quote(&overlap),
        ),
    ).unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            &format!("bridge::mode_exclusion_tests::{test}"),
            "--include-ignored",
            "--nocapture",
        ])
        .env("LURE_MODE_TEST_CHILD", "1")
        .env("LURE_MODE_TEST_LOG", &log)
        .env("LURE_PI_PATH", executable)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        !overlap.exists(),
        "发现旧进程仍存活时启动新进程：{}",
        fs::read_to_string(&overlap).unwrap_or_default()
    );
    println!("{}", String::from_utf8_lossy(&output.stdout));
    println!(
        "进程启动审计（PID 模式）：\n{}",
        fs::read_to_string(log).unwrap()
    );
}

fn size() -> GridSize {
    GridSize {
        columns: 100,
        rows: 30,
        pixel_width: 800,
        pixel_height: 480,
    }
}

fn launch(
    desktop: &Desktop,
    id: &str,
    root: &Path,
    chat: bool,
) -> Result<mpsc::Receiver<serde_json::Value>, BridgeError> {
    fn channel<T>(tx: mpsc::Sender<serde_json::Value>) -> Channel<T> {
        Channel::new(move |body| {
            let _ = tx.send(body.deserialize::<serde_json::Value>().unwrap());
            Ok(())
        })
    }
    let (tx, rx) = mpsc::channel();
    if chat {
        desktop.start_chat(id.into(), root, channel(tx))?;
    } else {
        desktop.start(id.into(), root, size(), channel(tx))?;
    }
    Ok(rx)
}

fn ready(desktop: &Desktop, id: &str, chat: bool, rx: &mpsc::Receiver<serde_json::Value>) {
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        let event = rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .expect("等待 Pi 就绪超时");
        match event["kind"].as_str().unwrap() {
            "started" if chat => desktop
                .send_chat(
                    id,
                    ChatCommand::GetState {
                        id: "handshake".into(),
                    },
                )
                .unwrap(),
            "output" if !chat => return,
            "rpc" if event["record"]["id"] == "handshake" => return,
            "error" | "exited" => panic!("Pi 未就绪：{event}"),
            _ => {}
        }
    }
}

fn assert_live(expected: usize) {
    let log = std::env::var_os("LURE_MODE_TEST_LOG").unwrap();
    let text = fs::read_to_string(log).unwrap();
    let alive = text
        .lines()
        .filter(|line| {
            let pid = line.split_whitespace().next().unwrap();
            Command::new("kill")
                .args(["-0", pid])
                .output()
                .unwrap()
                .status
                .success()
        })
        .count();
    assert_eq!(alive, expected, "运行中的测试 Pi 数量不正确：{text}");
}

fn exercise() {
    let desktop = Desktop::new().unwrap();
    let root = tempfile::tempdir().unwrap();
    let alias_root = tempfile::tempdir().unwrap();
    let alias = alias_root.path().join("same-project");
    symlink(root.path(), &alias).unwrap();
    for round in 0..6 {
        let chat = round % 2 == 1;
        let id = format!("mode-{round}");
        let rx = launch(&desktop, &id, root.path(), chat).unwrap();
        ready(&desktop, &id, chat, &rx);
        assert_live(1);
        for opposite in [false, true] {
            assert!(
                launch(&desktop, "duplicate", &alias, opposite).is_err(),
                "同目录别名不应绕过模式互斥"
            );
        }
        // 即使已发停止请求，未经过 stop 的确认流程前也不能复用目录。
        desktop
            .lock()
            .unwrap()
            .get_mut(&id)
            .unwrap()
            .run
            .request_stop();
        assert!(launch(&desktop, "too-early", root.path(), !chat).is_err());
        desktop.stop(&id).unwrap();
        assert!(desktop.lock().unwrap().is_empty());
        assert_live(0);
        println!(
            "第 {} 轮 {}：运行中 1 个，确认回收后 0 个",
            round + 1,
            if chat { "RPC" } else { "PTY" }
        );
    }
    // 两种模式同时争抢空闲项目时，桌面注册表只能接纳一个。
    let barrier = std::sync::Barrier::new(2);
    let (pty, rpc) = std::thread::scope(|scope| {
        let left = scope.spawn(|| {
            barrier.wait();
            launch(&desktop, "race-pty", root.path(), false)
        });
        let right = scope.spawn(|| {
            barrier.wait();
            launch(&desktop, "race-rpc", &alias, true)
        });
        (left.join().unwrap(), right.join().unwrap())
    });
    assert_ne!(pty.is_ok(), rpc.is_ok(), "并发启动必须恰好有一个成功");
    let (id, chat, rx) = match (pty, rpc) {
        (Ok(rx), Err(_)) => ("race-pty", false, rx),
        (Err(_), Ok(rx)) => ("race-rpc", true, rx),
        _ => unreachable!(),
    };
    ready(&desktop, id, chat, &rx);
    assert_live(1);
    desktop.shutdown().unwrap();
    assert_live(0);
    println!("PTY/RPC 并发争抢：仅一个成功，最终全部回收");
}

#[test]
fn repeated_switches_and_concurrent_starts_never_overlap() {
    if std::env::var_os("LURE_MODE_TEST_CHILD").is_none() {
        isolated_child(
            "repeated_switches_and_concurrent_starts_never_overlap",
            false,
        );
    } else {
        exercise();
    }
}

#[test]
#[ignore = "需要本机 Pi；指定 LURE_REAL_PI_PATH 后显式运行，不发送模型请求"]
fn real_pi_modes_never_overlap() {
    if std::env::var_os("LURE_MODE_TEST_CHILD").is_none() {
        // 子测试也需要显式启用 ignored，由隔离入口统一传入。
        isolated_child("real_pi_modes_never_overlap", true);
    } else {
        exercise();
    }
}
