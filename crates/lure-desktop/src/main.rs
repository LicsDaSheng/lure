#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    if let Err(error) = lure_desktop::run() {
        eprintln!("无法启动 Lure：{error}");
        std::process::exit(1);
    }
}
