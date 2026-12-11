//! 独立于 Pi 进程的只读会话列表查询；默认使用登录 shell 环境中的 Pi 项目存储。
use lure_pi_runtime::{SessionList, session_page};
use std::path::{Path, PathBuf};

fn query(
    project: &Path,
    storage: &Path,
    cursor: Option<&str>,
    search: &str,
) -> Result<SessionList, String> {
    session_page(project, storage, cursor, search).map_err(|error| error.to_string())
}

/// 无需活动终端或 RPC 连接；不创建目录、不读取正文供界面使用。
#[tauri::command]
pub(crate) async fn query_project_sessions(
    path: PathBuf,
    cursor: Option<String>,
    search: Option<String>,
    desktop: tauri::State<'_, std::sync::Arc<crate::bridge::Desktop>>,
    drafts: tauri::State<'_, std::sync::Arc<crate::drafts::Drafts>>,
) -> Result<SessionList, String> {
    static SCANS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = SCANS
        .try_acquire()
        .map_err(|_| "历史查询繁忙，请稍后刷新")?;
    let storage = desktop.session_storage(&path).await?;
    let drafts = drafts.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let search = search.as_deref().unwrap_or_default();
        let project = path.canonicalize().map_err(|error| error.to_string())?;
        let mut list = query_default(&project, &storage, cursor.as_deref(), search)?;
        let pending = drafts.pending_ids(&project)?;
        list.sessions
            .retain(|summary| !pending.contains(&summary.id));
        Ok(list)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn query_default(
    project: &Path,
    storage: &Path,
    cursor: Option<&str>,
    search: &str,
) -> Result<SessionList, String> {
    match std::fs::metadata(storage) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(SessionList::default()),
        Err(error) => Err(error.to_string()),
        Ok(_) => query(project, storage, cursor, search),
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
            query_default(project.path(), &missing, None, "")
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
        let result = query(project.path(), storage.path(), None, "").unwrap();
        assert_eq!(result.sessions.len(), 1);
        assert_eq!(result.sessions[0].id, "history");
        assert_eq!(std::fs::read_to_string(file).unwrap(), content);
        assert!(result.current_reference.is_none());
    }

    #[test]
    fn unavailable_storage_is_an_error_not_empty_history() {
        let project = tempfile::tempdir().unwrap();
        let missing = project.path().join("missing");
        assert!(query(project.path(), &missing, None, "").is_err());
        assert!(!missing.exists());
    }
}
