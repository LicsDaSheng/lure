use crate::{
    bridge::{BridgeError, Desktop},
    chat_protocol::{ChatCommand, ChatEvent},
};
use std::{path::PathBuf, sync::Arc};
use tauri::{State, ipc::Channel};

#[tauri::command]
pub(crate) async fn start_chat(
    id: String,
    path: PathBuf,
    events: Channel<ChatEvent>,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), BridgeError> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || desktop.start_chat(id, &path, events))
        .await
        .map_err(|error| BridgeError::Invalid(error.to_string()))?
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri IPC 接收所有权参数")]
pub(crate) fn send_chat(
    id: String,
    command: ChatCommand,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), BridgeError> {
    desktop.send_chat(&id, command)
}

#[tauri::command]
pub(crate) async fn list_chat_sessions(
    id: String,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<lure_pi_runtime::SessionList, BridgeError> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || desktop.list_chat_sessions(&id))
        .await
        .map_err(|error| BridgeError::Invalid(error.to_string()))?
}
#[tauri::command]
pub(crate) async fn change_chat_session(
    id: String,
    reference: Option<String>,
    stop: bool,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<crate::chat_sessions::SessionSnapshot, BridgeError> {
    let desktop = desktop.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        desktop.change_chat_session(&id, reference.as_deref(), stop)
    })
    .await
    .map_err(|error| BridgeError::Invalid(error.to_string()))?
}
