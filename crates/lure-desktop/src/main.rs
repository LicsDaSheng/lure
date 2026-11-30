#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[path = "desktop/app.rs"]
mod app;

fn main() {
    app::run();
}
