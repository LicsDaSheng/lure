//! 独立于 Pi 进程的只读会话列表查询；调用方显式提供存储范围。
use lure_pi_runtime::{SessionIndex, SessionList};
use std::{
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

fn query(project: &Path, storage: &Path) -> Result<SessionList, String> {
    SessionIndex::default()
        .list(project, storage, &AtomicBool::new(false))
        .map_err(|error| error.to_string())
}

/// 无需活动终端或 RPC 连接；不创建目录、不读取正文供界面使用。
#[tauri::command]
pub(crate) async fn list_chat_sessions(
    path: PathBuf,
    storage: PathBuf,
) -> Result<SessionList, String> {
    tauri::async_runtime::spawn_blocking(move || query(&path, &storage))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_project_sessions_without_a_pi_process() {
        let project = tempfile::tempdir().unwrap();
        let storage = tempfile::tempdir().unwrap();
        let header = serde_json::json!({
            "type": "session", "version": 3, "id": "history",
            "timestamp": "2026-01-01T00:00:00Z", "cwd": project.path().canonicalize().unwrap()
        });
        let file = storage.path().join("history.jsonl");
        let content = format!("{header}\n");
        std::fs::write(&file, &content).unwrap();
        let result = query(project.path(), storage.path()).unwrap();
        assert_eq!(result.sessions.len(), 1);
        assert_eq!(result.sessions[0].id, "history");
        assert_eq!(std::fs::read_to_string(file).unwrap(), content);
        assert!(result.current_reference.is_none());
    }

    #[test]
    fn unavailable_storage_is_an_error_not_empty_history() {
        let project = tempfile::tempdir().unwrap();
        let missing = project.path().join("missing");
        assert!(query(project.path(), &missing).is_err());
        assert!(!missing.exists());
    }
}
