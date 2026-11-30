//! The production desktop port, exercised without a native window or installed Pi.
#![cfg(unix)]
use lure_desktop::{
    application::sessions::{AppMessage, SessionController},
    project_catalog::{ProjectDirectory, ProjectEntry},
    terminal::TerminalPalette,
    terminal_session::SessionPhase,
};
use std::{path::Path, time::Duration};
fn project(path: &Path) -> ProjectEntry {
    ProjectEntry {
        name: "synthetic".into(),
        directory: ProjectDirectory::new(path).unwrap(),
    }
}
fn receive(messages: &async_channel::Receiver<AppMessage>) -> AppMessage {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap()
        .block_on(async {
            tokio::time::timeout(Duration::from_secs(15), messages.recv())
                .await
                .unwrap()
                .unwrap()
        })
}
#[test]
fn production_adapter_routes_input_resize_output_and_cross_window_cleanup() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let script = directory.path().join("pi");
    std::fs::write(
        &script,
        "#!/bin/sh\nread value; printf 'result:%s' \"$value\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "adapter_child_driver", "--nocapture"])
        .env("LURE_ADAPTER_TEST_DRIVER", directory.path())
        .env("LURE_PI_PATH", script)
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
fn adapter_child_driver() {
    let Some(directory) = std::env::var_os("LURE_ADAPTER_TEST_DRIVER") else {
        return;
    };
    let directory = Path::new(&directory);
    let (sender, messages) = async_channel::unbounded();
    let mut controller = SessionController::new(sender, std::rc::Rc::default());
    let id = controller.open_or_get(project(directory), (80, 24));
    let started = receive(&messages);
    assert!(matches!(started, AppMessage::Started { .. }));
    controller.apply_event(started, TerminalPalette::default());
    controller.resize_all((100, 30));
    controller.send_input(id, b"hello\n");
    while controller.get(id).unwrap().phase() != SessionPhase::Exited {
        controller.apply_event(receive(&messages), TerminalPalette::default());
    }
    assert!(
        controller
            .get(id)
            .unwrap()
            .terminal
            .lines()
            .iter()
            .any(|line| line.text().contains("result:hello"))
    );
    assert!(controller.get(id).unwrap().exit().unwrap().success);
    // Natural exit is not release. Another window cannot bypass the production reservation.
    let (other_sender, other_messages) = async_channel::unbounded();
    let mut other = SessionController::new(other_sender, std::rc::Rc::default());
    let other_id = other.open_or_get(project(directory), (80, 24));
    let failed = receive(&other_messages);
    assert!(matches!(failed, AppMessage::StartFailed { .. }));
    other.apply_event(failed, TerminalPalette::default());
    assert_eq!(other.get(other_id).unwrap().phase(), SessionPhase::Error);
    controller.close(id);
    assert!(matches!(
        receive(&messages),
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
    assert!(controller.get(id).is_none());
    other.restart(other_id);
    let cleaned = receive(&other_messages);
    assert!(matches!(
        cleaned,
        AppMessage::Cleaned { result: Ok(()), .. }
    ));
    other.apply_event(cleaned, TerminalPalette::default());
    let started = receive(&other_messages);
    assert!(matches!(started, AppMessage::Started { .. }));
    other.apply_event(started, TerminalPalette::default());
    other.close_all();
    loop {
        if matches!(
            receive(&other_messages),
            AppMessage::Cleaned { result: Ok(()), .. }
        ) {
            break;
        }
    }
}
