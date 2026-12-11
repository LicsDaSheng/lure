use crate::{
    bridge::{BridgeError, Desktop},
    chat_protocol::ChatCommand,
    managed_chat::Poll,
};
use std::{path::PathBuf, sync::Arc};
use tauri::State;

#[tauri::command]
pub(crate) async fn open_history_chat(
    path: PathBuf,
    reference: String,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<String, BridgeError> {
    let desktop = desktop.inner().clone();
    let (project, intent) = tauri::async_runtime::spawn_blocking({
        let desktop = desktop.clone();
        move || {
            let project = path
                .canonicalize()
                .map_err(|error| BridgeError::Invalid(error.to_string()))?;
            let intent = desktop.managed.prepare_open(&project)?;
            Ok::<_, BridgeError>((project, intent))
        }
    })
    .await
    .map_err(|error| BridgeError::Invalid(error.to_string()))??;
    let storage = desktop
        .session_storage(&project)
        .await
        .map_err(BridgeError::Invalid)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = lure_pi_runtime::resolve_session(&project, &storage, &reference)
            .map_err(|error| BridgeError::Invalid(format!("无法定位原会话：{error}")))?;
        desktop
            .managed
            .open(&desktop.runtime, &intent, project, reference, target)
    })
    .await
    .map_err(|error| BridgeError::Invalid(error.to_string()))?
}

#[tauri::command]
pub(crate) async fn managed_send(
    id: String,
    command: ChatCommand,
    generation: Option<u64>,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), BridgeError> {
    let desktop = desktop.inner().clone();
    let accepted_at = std::time::Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        desktop
            .managed
            .send_at(&id, command, generation, accepted_at)
            .map_err(|error| BridgeError::Invalid(format!("LURE_REJECTED: {error}")))
    })
    .await
    .map_err(|error| BridgeError::Invalid(error.to_string()))?
}

#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 接收拥有所有权的参数")]
pub(crate) fn poll_chats(
    view: Option<(String, u64)>,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<Poll, BridgeError> {
    desktop.managed.poll(view)
}

#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 接收拥有所有权的参数")]
pub(crate) fn touch_chat(id: String, desktop: State<'_, Arc<Desktop>>) -> Result<(), BridgeError> {
    desktop.managed.touch(&id)
}

#[tauri::command]
pub(crate) async fn close_project_chats(
    path: PathBuf,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), BridgeError> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = path
            .canonicalize()
            .map_err(|error| BridgeError::Invalid(error.to_string()))?;
        desktop.managed.close(None, Some(&project))
    })
    .await
    .map_err(|error| BridgeError::Invalid(error.to_string()))?
}

#[tauri::command]
pub(crate) async fn close_chats(desktop: State<'_, Arc<Desktop>>) -> Result<(), BridgeError> {
    let desktop = desktop.inner().clone();
    let result = tauri::async_runtime::spawn_blocking({
        let desktop = desktop.clone();
        move || desktop.managed.close(None, None)
    })
    .await
    .map_err(|error| BridgeError::Invalid(error.to_string()))?;
    if result.is_err() {
        desktop.managed.resume();
    }
    result
}
