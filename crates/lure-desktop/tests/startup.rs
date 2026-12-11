#![cfg(target_os = "macos")]

use std::{
    fs,
    io::{Read, Seek},
    process::Command,
    time::{Duration, Instant},
};

#[test]
fn 草稿锁已占用时提示退出其他实例而不是崩溃() {
    let home = tempfile::tempdir().unwrap();
    let prod_lure = home.path().join(".pi/lure");
    let lure = if tauri::is_dev() {
        home.path().join(".pi/lure-dev")
    } else {
        prod_lure.clone()
    };
    fs::create_dir_all(&lure).unwrap();
    let owner = fs::File::create(lure.join("drafts.lock")).unwrap();
    owner.try_lock().unwrap();

    let mut stderr = tempfile::tempfile().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_lure-desktop"))
        .env("HOME", home.path())
        .stderr(stderr.try_clone().unwrap())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            child.wait().unwrap();
            panic!("草稿锁已占用时，第二个实例应及时退出");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    stderr.rewind().unwrap();
    let mut message = String::new();
    stderr.read_to_string(&mut message).unwrap();
    assert_eq!(status.code(), Some(1), "{status}: {message}");
    assert!(message.contains("请退出其他 Lure 实例后重试"), "{message}");
    if tauri::is_dev() {
        assert!(!prod_lure.exists(), "开发版不应创建正式版草稿目录");
    }
}
