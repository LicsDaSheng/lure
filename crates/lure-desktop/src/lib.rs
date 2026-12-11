//! Lure 的 Tauri 桌面适配层。Pi 执行由 lure-pi-runtime 管理，对话通过结构化 RPC 呈现。
mod attachments;
mod bridge;
mod chat_commands;
mod chat_protocol;
#[cfg(test)]
mod chat_sessions;
mod display;
mod drafts;
mod image_preview;
mod managed_chat;
mod opener;
mod project_catalog;
mod project_git;
mod project_store;
mod session_queries;

use bridge::{BridgeError, Desktop};
use project_catalog::{ProjectDirectory, ProjectEntry, ProjectRepository};
use project_store::YamlProjectRepository;
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager, State};

#[derive(Serialize)]
struct Project {
    name: String,
    path: String,
}
struct Catalog {
    repository: YamlProjectRepository,
    lock: Mutex<()>,
}

fn should_remove_native_menu(target_os: &str) -> bool {
    target_os != "macos"
}

#[cfg(test)]
mod menu_tests {
    use super::should_remove_native_menu;

    #[test]
    fn macos保留原生编辑菜单以支持标准快捷键() {
        assert!(!should_remove_native_menu("macos"));
    }

    #[test]
    fn 其他平台继续使用无菜单的自定义窗口() {
        assert!(should_remove_native_menu("windows"));
        assert!(should_remove_native_menu("linux"));
    }
}

fn projects(catalog: &Catalog) -> Result<Vec<Project>, String> {
    Ok(catalog
        .repository
        .load()
        .map_err(|error| error.to_string())?
        .entries()
        .iter()
        .map(|entry| Project {
            name: entry.display_name(),
            path: entry.path().to_string_lossy().into_owned(),
        })
        .collect())
}
#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri IPC 命令接收反序列化的所有权参数"
)]
fn list_projects(catalog: State<'_, Catalog>) -> Result<Vec<Project>, String> {
    let _guard = catalog.lock.lock().map_err(|error| error.to_string())?;
    projects(&catalog)
}
#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri IPC 命令接收反序列化的所有权参数"
)]
fn add_project(
    path: PathBuf,
    name: String,
    catalog: State<'_, Catalog>,
) -> Result<Vec<Project>, String> {
    let _guard = catalog.lock.lock().map_err(|error| error.to_string())?;
    let current = catalog
        .repository
        .load()
        .map_err(|error| error.to_string())?;
    let next = current
        .prepare_registration(ProjectEntry {
            name: name.replace(['\n', '\r', '\t'], " ").trim().to_owned(),
            directory: ProjectDirectory::new(&path).map_err(|error| error.to_string())?,
        })
        .map_err(|error| error.to_string())?;
    catalog
        .repository
        .save(&next)
        .map_err(|error| error.to_string())?;
    projects(&catalog)
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 接收状态参数")]
fn initialize_desktop(store: State<'_, Arc<attachments::Attachments>>) -> Result<(), String> {
    // 重载丢弃未提交草稿，不停止原生拥有的 Pi 进程。
    store.discard_unsubmitted()
}
#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri 命令需要状态参数所有权"
)]
fn set_proxy_enabled(enabled: bool, desktop: State<'_, Arc<Desktop>>) -> Result<(), BridgeError> {
    desktop.set_proxy_enabled(enabled)
}
#[tauri::command]
async fn stop_chat(id: String, desktop: State<'_, Arc<Desktop>>) -> Result<(), BridgeError> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || desktop.managed.close(Some(&id), None))
        .await
        .map_err(|error| BridgeError::Invalid(error.to_string()))?
}
#[tauri::command]
async fn open_link(target: String, kind: opener::LinkKind, path: PathBuf) -> Result<(), String> {
    let target = opener::resolve_link(kind, &target, &path).map_err(|error| error.message())?;
    tauri::async_runtime::spawn_blocking(move || {
        open::that_detached(target.system_target()?).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
/// 启动唯一的桌面 WebView；关闭窗口前在后台等待全部 RPC 子进程回收。
///
/// # Errors
/// 返回初始化、路径或窗口构建错误。
#[expect(clippy::too_many_lines, reason = "Tauri 启动集中登记窗口和命令入口")]
pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let desktop = Arc::new(Desktop::new()?);
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::SIZE,
                )
                .build(),
        )
        .manage(desktop)
        .on_window_event(handle_window_event)
        .setup(|app| {
            // macOS 的剪切、复制、粘贴、撤销等标准快捷键由原生 Edit 菜单
            // 路由到当前 WebView 焦点；移除菜单会让对话输入框等控件失去这些能力。
            if should_remove_native_menu(std::env::consts::OS) {
                app.remove_menu()?;
            }
            let home = app.path().home_dir()?;
            let data = app.path().app_local_data_dir()?;
            app.manage(Arc::new(attachments::Attachments::new(&data)?));
            app.manage(Arc::new(drafts::Drafts::new(&home, &data)?));
            app.manage(Catalog {
                repository: YamlProjectRepository::new(project_store::projects_file_from_home(
                    &home,
                )),
                lock: Mutex::new(()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            session_queries::query_project_sessions,
            project_git::query_project_git,
            chat_commands::open_history_chat,
            chat_commands::managed_send,
            chat_commands::poll_chats,
            chat_commands::touch_chat,
            chat_commands::close_project_chats,
            chat_commands::close_chats,
            initialize_desktop,
            list_projects,
            add_project,
            set_proxy_enabled,
            stop_chat,
            open_link,
            image_preview::read_image_preview,
            drafts::list_drafts,
            drafts::load_draft,
            drafts::save_draft,
            drafts::attach_draft_image,
            drafts::remove_draft_image,
            drafts::discard_draft,
            drafts::read_draft_preview,
            drafts::send_draft,
            drafts::inspect_draft,
            attachments::begin_clipboard_image,
            attachments::read_attachment_preview,
            attachments::write_clipboard_image,
            attachments::finish_clipboard_image,
            attachments::release_clipboard_image,
            attachments::promote_clipboard_image,
        ])
        .build(tauri::generate_context!())?;
    let exit_allowed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    app.run(move |handle, event| {
        use std::sync::atomic::Ordering;
        match event {
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                if exit_allowed.load(Ordering::Acquire) {
                    return;
                }
                api.prevent_exit();
                if cfg!(target_os = "macos") && code.is_none() {
                    return;
                }
                let handle = handle.clone();
                let desktop = handle.state::<Arc<Desktop>>().inner().clone();
                let exit_allowed = exit_allowed.clone();
                if !desktop.begin_close() {
                    return;
                }
                tauri::async_runtime::spawn_blocking(move || {
                    if !confirm_shutdown(&handle, &desktop) {
                        return;
                    }
                    match desktop.shutdown() {
                        Ok(()) => {
                            exit_allowed.store(true, Ordering::Release);
                            handle.exit(0);
                        }
                        Err(error) => {
                            desktop.resume();
                            let _ = handle.emit("shutdown-error", error.to_string());
                        }
                    }
                });
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                } else {
                    handle.state::<Arc<Desktop>>().resume();
                    if let Some(config) = handle.config().app.windows.first()
                        && let Err(error) = tauri::WebviewWindowBuilder::from_config(handle, config)
                            .and_then(tauri::WebviewWindowBuilder::build)
                    {
                        eprintln!("无法重新打开窗口：{error}");
                    }
                }
            }
            _ => {}
        }
    });
    Ok(())
}

fn handle_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let desktop = window.state::<Arc<Desktop>>().inner().clone();
        if !desktop.begin_close() {
            return;
        }
        let window = window.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if !confirm_shutdown(window.app_handle(), &desktop) {
                return;
            }
            match desktop.shutdown() {
                Ok(()) => {
                    let _ = window.destroy();
                }
                Err(error) => {
                    desktop.resume();
                    let _ = window.emit("shutdown-error", error.to_string());
                }
            }
        });
    }
}

fn confirm_shutdown(handle: &tauri::AppHandle, desktop: &Desktop) -> bool {
    use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons};
    if !desktop.managed.quiesce() {
        return true;
    }
    let confirmed = handle
        .dialog()
        .message("关闭将停止正在工作的 Pi 会话。要继续吗？")
        .title("停止 Pi 任务")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "停止并关闭".into(),
            "取消".into(),
        ))
        .blocking_show();
    if !confirmed {
        desktop.resume();
    }
    confirmed
}
