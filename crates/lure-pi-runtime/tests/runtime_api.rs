//! Public ordinary-Pi API exercised with an isolated synthetic executable, never a model service.
#![cfg(unix)]
use lure_pi_runtime::{
    LaunchRequest, PiRuntime, RunEvent, RunEventKind, RunEventSink, TerminalSize,
};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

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
fn public_runtime_routes_input_resize_final_output_exit_and_cleanup() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let script = directory.path().join("pi");
    std::fs::write(&script, "#!/usr/bin/python3\nimport sys,fcntl,termios,struct\nprint('ready',flush=True)\nsys.stdin.readline()\nprint(struct.unpack('HHHH',fcntl.ioctl(0,termios.TIOCGWINSZ,b'\\0'*8)),flush=True)\nprint('final-output',flush=True)\n").unwrap();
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
    let (sender, events) = mpsc::channel();
    let mut run = runtime
        .start(
            LaunchRequest {
                directory: directory.clone().into(),
                size: TerminalSize::with_pixels(80, 24, 640, 384),
            },
            Arc::new(Sink(sender)),
        )
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut output = Vec::new();
    let mut sent = false;
    loop {
        let event = events
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        assert_eq!(event.run, run.id());
        match event.kind {
            RunEventKind::Started => {}
            RunEventKind::Output(bytes) => {
                output.extend(bytes);
                if !sent && String::from_utf8_lossy(&output).contains("ready") {
                    run.resize(TerminalSize::with_pixels(100, 30, 800, 480))
                        .unwrap();
                    run.write_all(b"hello\n").unwrap();
                    sent = true;
                }
            }
            RunEventKind::Exited(status) => {
                assert!(status.success);
                let text = String::from_utf8_lossy(&output);
                assert!(text.contains("(30, 100, 800, 480)"), "{text}");
                assert!(text.contains("final-output"));
                run.request_stop();
            }
            RunEventKind::Cleaned => break,
            other => panic!("unexpected event {other:?}"),
        }
    }
    let (sender, events) = mpsc::channel();
    let mut active = runtime
        .start(
            LaunchRequest {
                directory: directory.into(),
                size: TerminalSize::new(80, 24),
            },
            Arc::new(Sink(sender)),
        )
        .unwrap();
    assert_ne!(active.id(), run.id());
    let mut ready = Vec::new();
    let mut exited = false;
    loop {
        match events.recv_timeout(Duration::from_secs(5)).unwrap().kind {
            RunEventKind::Started => {}
            RunEventKind::Output(bytes) => {
                ready.extend(bytes);
                if String::from_utf8_lossy(&ready).contains("ready") {
                    active.request_stop();
                }
            }
            RunEventKind::Exited(_) => exited = true,
            RunEventKind::Cleaned => {
                assert!(exited);
                break;
            }
            other => panic!("unexpected stop event {other:?}"),
        }
    }
}

#[test]
fn directory_failure_is_asynchronous_and_cleanup_is_separate() {
    let directory = tempfile::tempdir().unwrap();
    let runtime = PiRuntime::new().unwrap();
    let (sender, events) = mpsc::channel();
    let mut run = runtime
        .start(
            LaunchRequest {
                directory: directory.path().join("missing"),
                size: TerminalSize::new(80, 24),
            },
            Arc::new(Sink(sender)),
        )
        .unwrap();
    assert!(matches!(
        events.recv_timeout(Duration::from_secs(3)).unwrap().kind,
        RunEventKind::StartFailed(lure_pi_runtime::RuntimeError::Directory(_))
    ));
    assert!(
        events.try_recv().is_err(),
        "StartFailed must not release ownership"
    );
    run.request_stop();
    assert!(matches!(
        events.recv_timeout(Duration::from_secs(3)).unwrap().kind,
        RunEventKind::Cleaned
    ));
}
