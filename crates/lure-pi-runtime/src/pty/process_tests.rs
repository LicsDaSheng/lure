use std::ffi::OsString;
use std::time::{Duration, Instant};

use super::{PtyCommand, PtyEvent, PtyProcess, TerminalSize};

#[test]
fn rejects_zero_terminal_dimensions() {
    let command = PtyCommand::new("ignored", ".");
    let error = PtyProcess::spawn(command, TerminalSize::new(0, 24)).unwrap_err();
    assert!(error.to_string().contains("终端列数和行数必须大于零"));
}

#[cfg(unix)]
#[test]
fn streams_output_and_accepts_input_through_the_pty() {
    let mut command = PtyCommand::new("/bin/sh", ".");
    command.args = vec![
        OsString::from("-c"),
        OsString::from("read value; printf 'echo:%s' \"$value\""),
    ];
    let (mut process, events) = PtyProcess::spawn(command, TerminalSize::new(80, 24)).unwrap();

    process.write_all(b"hello\n").unwrap();

    let deadline = Instant::now() + Duration::from_secs(3);
    let mut output = Vec::new();
    let mut exited = false;
    while Instant::now() < deadline && !exited {
        match events.recv_timeout(Duration::from_millis(100)) {
            Ok(PtyEvent::Output(bytes)) => output.extend(bytes),
            Ok(PtyEvent::Exited(status)) => {
                assert!(status.success);
                exited = true;
            }
            Ok(PtyEvent::ReadFailed(message)) => panic!("PTY 读取失败：{message}"),
            Err(_) => {}
        }
    }

    let text = String::from_utf8_lossy(&output);
    assert!(text.contains("echo:hello"), "实际输出：{text:?}");
    assert!(exited, "子进程未在超时内退出");
}

#[cfg(unix)]
#[test]
fn resizes_and_stops_a_running_process() {
    let mut command = PtyCommand::new("/bin/sh", ".");
    command.args = vec![OsString::from("-c"), OsString::from("sleep 30")];
    let (mut process, events) = PtyProcess::spawn(command, TerminalSize::new(80, 24)).unwrap();

    process.resize(TerminalSize::new(120, 40)).unwrap();
    assert_eq!(process.size().unwrap(), TerminalSize::new(120, 40));
    process.stop_handle().request_stop();

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Ok(PtyEvent::Exited(_)) = events.recv_timeout(Duration::from_millis(100)) {
            return;
        }
    }
    panic!("停止后没有收到退出事件");
}

#[cfg(unix)]
#[test]
fn shutdown_confirmation_joins_reader_waiter_and_child() {
    let mut command = PtyCommand::new("/bin/sh", ".");
    command.args = vec!["-c".into(), "printf ready; read value".into()];
    let (mut process, events) = PtyProcess::spawn(command, TerminalSize::new(80, 24)).unwrap();
    assert!(matches!(
        events.recv_timeout(Duration::from_secs(3)).unwrap(),
        PtyEvent::Output(_)
    ));
    assert!(!process.wait_for_exit(Duration::ZERO).unwrap());
    process.stop_handle().request_stop();
    assert!(process.wait_for_exit(Duration::from_secs(3)).unwrap());
    assert!(process.wait_for_exit(Duration::ZERO).unwrap());
    let events: Vec<_> = events.iter().collect();
    assert!(matches!(events.last(), Some(PtyEvent::Exited(_))));
}

#[cfg(unix)]
#[test]
fn stop_escalates_when_direct_child_ignores_hangup() {
    let mut command = PtyCommand::new("/bin/sh", ".");
    command.args = vec!["-c".into(), "trap '' HUP; printf ready; read value".into()];
    let (mut process, events) = PtyProcess::spawn(command, TerminalSize::new(80, 24)).unwrap();
    assert!(matches!(
        events.recv_timeout(Duration::from_secs(3)).unwrap(),
        PtyEvent::Output(_)
    ));
    process.stop_handle().request_stop();
    assert!(process.wait_for_exit(Duration::from_secs(3)).unwrap());
    assert!(matches!(events.iter().last(), Some(PtyEvent::Exited(_))));
}

#[cfg(unix)]
#[test]
fn exit_is_delivered_only_after_all_final_output() {
    let mut command = PtyCommand::new("/bin/sh", ".");
    command.args = vec![
        "-c".into(),
        "i=0; while [ $i -lt 5000 ]; do printf final; i=$((i+1)); done".into(),
    ];
    let (mut process, events) = PtyProcess::spawn(command, TerminalSize::new(80, 24)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut count = 0;
    loop {
        match events
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap()
        {
            PtyEvent::Output(bytes) => count += bytes.len(),
            PtyEvent::Exited(status) => {
                assert!(status.success);
                assert_eq!(count, 25_000);
                break;
            }
            PtyEvent::ReadFailed(message) => panic!("{message}"),
        }
    }
    assert!(process.wait_for_exit(Duration::from_secs(3)).unwrap());
}

#[cfg(unix)]
#[test]
fn final_directory_validation_rejects_a_retargeted_canonical_lease() {
    let root = tempfile::tempdir().unwrap();
    let original = root.path().join("original");
    let replacement = root.path().join("replacement");
    std::fs::create_dir(&original).unwrap();
    std::fs::create_dir(&replacement).unwrap();
    let expected = original.canonicalize().unwrap();
    std::fs::rename(&original, root.path().join("moved")).unwrap();
    std::os::unix::fs::symlink(&replacement, &original).unwrap();
    let command = PtyCommand::new("never-run", &expected);
    assert!(matches!(
        PtyProcess::spawn_checked(command, TerminalSize::new(80, 24), Some(&expected)),
        Err(super::PtyError::InvalidWorkingDirectory(_))
    ));
}
