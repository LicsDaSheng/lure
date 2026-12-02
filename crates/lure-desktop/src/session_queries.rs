//! 独立于 Pi 进程的只读会话列表查询；默认使用登录 shell 环境中的 Pi 项目存储。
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
pub(crate) async fn query_project_sessions(
    path: PathBuf,
    storage: Option<PathBuf>,
    desktop: tauri::State<'_, std::sync::Arc<crate::bridge::Desktop>>,
) -> Result<SessionList, String> {
    let explicit = storage.is_some();
    let storage = match storage {
        Some(storage) => storage,
        None => desktop.session_storage(&path).await?,
    };
    tauri::async_runtime::spawn_blocking(move || {
        if explicit {
            query(&path, &storage)
        } else {
            query_default(&path, &storage)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn query_default(project: &Path, storage: &Path) -> Result<SessionList, String> {
    match std::fs::metadata(storage) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(SessionList::default()),
        Err(error) => Err(error.to_string()),
        Ok(_) => query(project, storage),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_project_storage_absent_is_empty_without_creation() {
        let project = tempfile::tempdir().unwrap();
        let missing = project.path().join("missing");
        assert!(
            query_default(project.path(), &missing)
                .unwrap()
                .sessions
                .is_empty()
        );
        assert!(!missing.exists());
    }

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
