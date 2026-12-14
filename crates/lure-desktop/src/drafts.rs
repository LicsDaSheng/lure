//! 应用草稿及首次提交日志。这里不缓存原生会话正文。
use crate::{attachments::Attachments, bridge::Desktop};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::State;
use uuid::Uuid;

const TEXT: usize = 64 * 1024;
const LIMIT: usize = 16;
const IMAGE_LIMIT: usize = 8;
const IMAGE_QUOTA: u64 = 256 * 1024 * 1024;
const MAX_ROW: u64 = 512 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DraftImage {
    id: String,
    name: String,
    size: u64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    id: String,
    project: PathBuf,
    pub(crate) version: u64,
    text: String,
    images: Vec<DraftImage>,
    #[serde(skip_serializing)]
    #[serde(default)]
    pending: Option<Submission>,
    pi_id: Option<String>,
    // 状态由落盘记录推导，但必须随 IPC 发送给输入框。
    #[serde(skip_deserializing)]
    status: DraftStatus,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
enum DraftStatus {
    #[default]
    Editing,
    Pending,
    Saved,
}
#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Submission {
    pub(crate) pi_id: String,
    pub(crate) prompt: String,
    version: u64,
    #[serde(skip)]
    pub(crate) title: String,
}
pub(crate) struct Drafts {
    root: PathBuf,
    sent: PathBuf,
    gate: Mutex<()>,
    _owner: fs::File,
}
#[derive(Debug, thiserror::Error)]
pub(crate) enum DraftsOpenError {
    #[error("草稿目录正在使用，请退出其他 Lure 实例后重试")]
    InUse,
    #[error("无法打开草稿目录：{0}")]
    Io(#[from] std::io::Error),
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}
fn key(id: &str) -> Result<(), String> {
    if Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id && uuid.get_version_num() == 4) {
        Ok(())
    } else {
        Err("草稿标识无效".into())
    }
}
fn private_dir(path: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => Ok(()),
        Err(error)
            if error.kind() == std::io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(path)?.is_dir() =>
        {
            Ok(())
        }
        Err(error) => Err(error),
    }
}
impl Drafts {
    pub(crate) fn new(home: &Path, app_data: &Path) -> Result<Self, DraftsOpenError> {
        let pi = home.join(".pi");
        fs::create_dir_all(&pi)?;
        let lure = pi.join(if tauri::is_dev() { "lure-dev" } else { "lure" });
        private_dir(&lure)?;
        let root = lure.join("drafts");
        private_dir(&root)?;
        let lock = lure.join("drafts.lock");
        if fs::symlink_metadata(&lock).is_ok_and(|meta| !meta.is_file()) {
            return Err(std::io::Error::other("草稿锁不是普通文件").into());
        }
        let owner = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .read(true)
            .open(lock)?;
        match owner.try_lock() {
            Ok(()) => {}
            Err(fs::TryLockError::WouldBlock) => return Err(DraftsOpenError::InUse),
            Err(fs::TryLockError::Error(error)) => return Err(error.into()),
        }
        Ok(Self {
            root,
            sent: app_data.join("chat-images"),
            gate: Mutex::default(),
            _owner: owner,
        })
    }
    fn read(&self, id: &str) -> Result<Option<Draft>, String> {
        key(id)?;
        let path = self.root.join(format!("{id}.json"));
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() <= MAX_ROW => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            _ => return Err("草稿文件无效或超限".into()),
        }
        let file = fs::File::open(path).map_err(err)?;
        let mut bytes = Vec::new();
        file.take(MAX_ROW + 1)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        if bytes.len() as u64 > MAX_ROW {
            return Err("草稿文件超限".into());
        }
        let mut draft: Draft = serde_json::from_slice(&bytes).map_err(err)?;
        if draft.id != id
            || draft.text.len() > TEXT
            || draft.images.len() > IMAGE_LIMIT
            || draft
                .pending
                .as_ref()
                .is_some_and(|entry| key(&entry.pi_id).is_err() || entry.prompt.len() > 128 * 1024)
            || draft.pi_id.as_ref().is_some_and(|id| key(id).is_err())
        {
            return Err("草稿内容无效".into());
        }
        draft.status = if draft.pending.is_some() {
            DraftStatus::Pending
        } else if draft.pi_id.is_some() {
            DraftStatus::Saved
        } else {
            DraftStatus::Editing
        };
        Ok(Some(draft))
    }
    fn write(&self, draft: &Draft) -> Result<(), String> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Row<'a> {
            #[serde(flatten)]
            draft: &'a Draft,
            pending: &'a Option<Submission>,
        }
        let bytes = serde_json::to_vec(&Row {
            draft,
            pending: &draft.pending,
        })
        .map_err(err)?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.root).map_err(err)?;
        temp.write_all(&bytes).map_err(err)?;
        temp.as_file().sync_all().map_err(err)?;
        temp.persist(self.root.join(format!("{}.json", draft.id)))
            .map_err(err)?;
        #[cfg(unix)]
        fs::File::open(&self.root)
            .and_then(|root| root.sync_all())
            .map_err(err)?;
        Ok(())
    }
    fn rows(&self) -> Result<Vec<Draft>, String> {
        let mut rows = Vec::new();
        for entry in fs::read_dir(&self.root).map_err(err)? {
            let path = entry.map_err(err)?.path();
            let Some(id) = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .filter(|id| key(id).is_ok())
            else {
                continue;
            };
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            if rows.len() >= LIMIT {
                return Err("本地草稿条数超限".into());
            }
            if let Some(row) = self.read(id)? {
                rows.push(row);
            }
        }
        Ok(rows)
    }
    fn empty(id: String, project: PathBuf) -> Draft {
        Draft {
            id,
            project,
            version: 0,
            text: String::new(),
            images: Vec::new(),
            pending: None,
            pi_id: None,
            status: DraftStatus::Editing,
        }
    }
    fn row(&self, project: &Path, id: &str, expected: u64) -> Result<Draft, String> {
        let row = self
            .read(id)?
            .unwrap_or_else(|| Self::empty(id.into(), project.to_owned()));
        if row.project != project || row.version != expected {
            return Err("草稿已更新，请重新打开后重试".into());
        }
        Ok(row)
    }
    fn ensure_slot(&self, row: &Draft) -> Result<(), String> {
        if self.read(&row.id)?.is_none() && self.rows()?.len() >= LIMIT {
            return Err("草稿已达 16 份上限，旧草稿不会被覆盖".into());
        }
        Ok(())
    }
    fn save_editing(&self, row: &mut Draft) -> Result<(), String> {
        if row.text.is_empty() && row.images.is_empty() {
            let name = self.root.join(format!("{}.json", row.id));
            match fs::remove_file(name) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(err(error)),
            }
            row.version = 0;
            Ok(())
        } else {
            self.write(row)
        }
    }
    pub(crate) fn pending_ids(&self, project: &Path) -> Result<Vec<String>, String> {
        let _guard = self.gate.lock().map_err(err)?;
        Ok(self
            .rows()?
            .into_iter()
            .filter(|row| row.project == project)
            .filter_map(|row| row.pending.map(|pending| pending.pi_id))
            .collect())
    }
    fn save(&self, project: &Path, id: &str, expected: u64, text: String) -> Result<Draft, String> {
        if text.len() > TEXT {
            return Err("草稿文本最多 64 KiB".into());
        }
        let _guard = self.gate.lock().map_err(err)?;
        let mut row = self.row(project, id, expected)?;
        if row.text == text {
            return Ok(row);
        }
        if row.pending.is_some() || row.pi_id.is_some() {
            return Err("首次提交状态尚在处理，不能覆盖草稿".into());
        }
        self.ensure_slot(&row)?;
        row.text = text;
        row.version = row.version.saturating_add(1);
        self.save_editing(&mut row)?;
        Ok(row)
    }
    fn image_path(&self, draft: &str, image: &str) -> Result<PathBuf, String> {
        key(draft)?;
        if !image.starts_with("clipboard-")
            || image.len() > 60
            || !image
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.'))
        {
            return Err("附件引用无效".into());
        }
        Ok(self.root.join(draft).join("attachments").join(image))
    }
    fn attach(
        &self,
        project: &Path,
        id: &str,
        expected: u64,
        image: DraftImage,
        attachments: &Attachments,
    ) -> Result<Draft, String> {
        let _guard = self.gate.lock().map_err(err)?;
        let mut row = self.row(project, id, expected)?;
        self.ensure_slot(&row)?;
        if row.pending.is_some()
            || row.pi_id.is_some()
            || row.images.len() >= IMAGE_LIMIT
            || image.name.len() > 512
        {
            return Err("草稿不能继续添加附件".into());
        }
        let usage = self
            .rows()?
            .iter()
            .flat_map(|row| &row.images)
            .map(|item| item.size)
            .sum::<u64>();
        if image.size == 0
            || image.size > 16 * 1024 * 1024
            || usage.saturating_add(image.size) > IMAGE_QUOTA
        {
            return Err("草稿附件配额已满".into());
        }
        let path = self.image_path(id, &image.id)?;
        private_dir(&self.root.join(id)).map_err(err)?;
        private_dir(&self.root.join(id).join("attachments")).map_err(err)?;
        attachments.save_to(&image.id, &path, image.size)?;
        row.images.push(image);
        row.version = row.version.saturating_add(1);
        if let Err(error) = self.write(&row) {
            let _ = fs::remove_file(path);
            return Err(error);
        }
        Ok(row)
    }
    fn remove_image(
        &self,
        project: &Path,
        id: &str,
        expected: u64,
        image: &str,
    ) -> Result<Draft, String> {
        let _guard = self.gate.lock().map_err(err)?;
        let mut row = self.row(project, id, expected)?;
        if row.pending.is_some() || row.pi_id.is_some() {
            return Err("不能移除正在提交的附件".into());
        }
        let count = row.images.len();
        row.images.retain(|item| item.id != image);
        if row.images.len() != count {
            row.version = row.version.saturating_add(1);
            self.save_editing(&mut row)?;
            let _ = fs::remove_file(self.image_path(id, image)?);
            let _ = fs::remove_file(self.sent_path(id, image)?);
        }
        Ok(row)
    }
    fn sent_path(&self, id: &str, image: &str) -> Result<PathBuf, String> {
        self.image_path(id, image)?;
        Ok(self.sent.join(format!("{id}-{image}")))
    }
    fn prepare(&self, project: &Path, id: &str, expected: u64) -> Result<Submission, String> {
        let _guard = self.gate.lock().map_err(err)?;
        let mut row = self.row(project, id, expected)?;
        if row.pending.is_some() || row.pi_id.is_some() {
            return Err("这份草稿已提交或送达未确认，不会重复发送".into());
        }
        if row.text.trim_start().starts_with('/') {
            return Err("隔离会话不执行可能改变 Pi 会话身份的斜杠命令".into());
        }
        let mut prompt = row.text.clone();
        for item in &row.images {
            let source = self.image_path(id, &item.id)?;
            let meta = fs::symlink_metadata(&source).map_err(err)?;
            if !meta.is_file() || meta.len() != item.size {
                return Err("草稿附件已失效".into());
            }
            fs::create_dir_all(&self.sent).map_err(err)?;
            let path = self.sent_path(id, &item.id)?;
            if !path.exists() {
                let mut temp = tempfile::NamedTempFile::new_in(&self.sent).map_err(err)?;
                let copied = std::io::copy(
                    &mut fs::File::open(source).map_err(err)?.take(item.size + 1),
                    &mut temp,
                )
                .map_err(err)?;
                if copied != item.size {
                    return Err("复制附件时文件发生变化".into());
                }
                temp.as_file().sync_all().map_err(err)?;
                temp.persist_noclobber(&path).map_err(err)?;
            }
            if !prompt.is_empty() {
                prompt.push('\n');
            }
            prompt.push_str(path.to_str().ok_or("附件路径无效")?);
        }
        if prompt.trim().is_empty() || prompt.len() > 128 * 1024 {
            return Err("首次消息为空或超限".into());
        }
        let sent = Submission {
            pi_id: Uuid::new_v4().to_string(),
            prompt,
            version: row.version,
            title: row.text.trim().chars().take(160).collect(),
        };
        row.pending = Some(sent.clone());
        self.write(&row)?;
        Ok(sent)
    }
    pub(crate) fn finish(&self, id: &str, sent: &Submission, saved: bool) -> Result<(), String> {
        let _guard = self.gate.lock().map_err(err)?;
        let Some(mut row) = self.read(id)? else {
            return Ok(());
        };
        if row
            .pending
            .as_ref()
            .is_none_or(|pending| pending.pi_id != sent.pi_id)
        {
            return Ok(());
        }
        row.pending = None;
        let files = if saved && row.version == sent.version {
            row.text.clear();
            std::mem::take(&mut row.images)
        } else {
            Vec::new()
        };
        if saved {
            row.pi_id = Some(sent.pi_id.clone());
        }
        self.write(&row)?;
        if !saved {
            for image in &row.images {
                let _ = fs::remove_file(self.sent_path(id, &image.id)?);
            }
        }
        for item in files {
            let _ = fs::remove_file(self.image_path(id, &item.id)?);
        }
        Ok(())
    }
    fn discard(&self, project: &Path, id: &str, expected: u64) -> Result<(), String> {
        let _guard = self.gate.lock().map_err(err)?;
        let row = self.row(project, id, expected)?;
        if row.pending.is_some() {
            return Err("提交结果未确认，不能删除核对记录".into());
        }
        match fs::remove_file(self.root.join(format!("{id}.json"))) {
            Ok(()) => {
                for image in row.images {
                    let _ = fs::remove_file(self.image_path(id, &image.id)?);
                    if row.pi_id.is_none() {
                        let _ = fs::remove_file(self.sent_path(id, &image.id)?);
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(err(error)),
        }
        let _ = fs::remove_dir(self.root.join(id).join("attachments"));
        let _ = fs::remove_dir(self.root.join(id));
        Ok(())
    }
}

fn project(path: &Path) -> Result<PathBuf, String> {
    crate::project_catalog::ProjectDirectory::new(path)
        .map(|value| value.path().to_owned())
        .map_err(err)
}

#[derive(Serialize)]
pub(crate) struct DraftSummary {
    id: String,
    title: String,
    status: DraftStatus,
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn list_drafts(
    path: PathBuf,
    drafts: State<'_, Arc<Drafts>>,
) -> Result<Vec<DraftSummary>, String> {
    let project = project(&path)?;
    let _guard = drafts.gate.lock().map_err(err)?;
    Ok(drafts
        .rows()?
        .into_iter()
        .filter(|row| {
            row.project == project
                && (!row.text.is_empty()
                    || !row.images.is_empty()
                    || row.pending.is_some()
                    || row.pi_id.is_some())
        })
        .map(|row| DraftSummary {
            id: row.id,
            title: row.text.chars().take(80).collect(),
            status: row.status,
        })
        .collect())
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn load_draft(
    path: PathBuf,
    id: String,
    drafts: State<'_, Arc<Drafts>>,
) -> Result<Draft, String> {
    let project = project(&path)?;
    let _guard = drafts.gate.lock().map_err(err)?;
    let row = drafts
        .read(&id)?
        .unwrap_or_else(|| Drafts::empty(id, project.clone()));
    if row.project != project {
        return Err("草稿不属于此项目".into());
    }
    Ok(row)
}
#[tauri::command]
pub(crate) async fn save_draft(
    path: PathBuf,
    id: String,
    version: u64,
    text: String,
    drafts: State<'_, Arc<Drafts>>,
) -> Result<Draft, String> {
    let drafts = drafts.inner().clone();
    tauri::async_runtime::spawn_blocking(move || drafts.save(&project(&path)?, &id, version, text))
        .await
        .map_err(err)?
}
#[tauri::command]
pub(crate) async fn attach_draft_image(
    path: PathBuf,
    id: String,
    version: u64,
    image: DraftImage,
    drafts: State<'_, Arc<Drafts>>,
    attachments: State<'_, Arc<Attachments>>,
) -> Result<Draft, String> {
    let drafts = drafts.inner().clone();
    let attachments = attachments.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        drafts.attach(&project(&path)?, &id, version, image, &attachments)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn remove_draft_image(
    path: PathBuf,
    id: String,
    version: u64,
    image: String,
    drafts: State<'_, Arc<Drafts>>,
) -> Result<Draft, String> {
    drafts.remove_image(&project(&path)?, &id, version, &image)
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn discard_draft(
    path: PathBuf,
    id: String,
    version: u64,
    drafts: State<'_, Arc<Drafts>>,
) -> Result<(), String> {
    drafts.discard(&project(&path)?, &id, version)
}
#[tauri::command]
pub(crate) async fn read_draft_preview(
    id: String,
    image: String,
    drafts: State<'_, Arc<Drafts>>,
) -> Result<String, String> {
    let path = drafts.image_path(&id, &image)?;
    tauri::async_runtime::spawn_blocking(move || crate::image_preview::thumbnail(&path))
        .await
        .map_err(err)?
}
#[tauri::command]
pub(crate) async fn send_draft(
    path: PathBuf,
    id: String,
    version: u64,
    drafts: State<'_, Arc<Drafts>>,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    let drafts = drafts.inner().clone();
    let desktop = desktop.inner().clone();
    let project = project(&path)?;
    let intent = desktop.managed.prepare_open(&project).map_err(err)?;
    let storage = desktop.session_storage(&project).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let sent = drafts.prepare(&project, &id, version)?;
        if let Err(error) = desktop.managed.start_draft(
            &desktop.runtime,
            &intent,
            project,
            storage,
            &id,
            &sent,
            drafts.clone(),
        ) {
            drafts.finish(&id, &sent, false)?;
            return Err(err(error));
        }
        Ok(())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub(crate) async fn inspect_draft(
    path: PathBuf,
    id: String,
    drafts: State<'_, Arc<Drafts>>,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<Option<String>, String> {
    let project = project(&path)?;
    if desktop.managed.draft_in_progress(&id).map_err(err)? {
        return Ok(None);
    }
    let storage = desktop.session_storage(&project).await?;
    let drafts = drafts.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(row) = drafts.read(&id)? else {
            return Ok(None);
        };
        if row.project != project {
            return Err("草稿不属于此项目".into());
        }
        if let Some(pi_id) = row.pi_id {
            return Ok(lure_pi_runtime::saved_session(&project, &storage, &pi_id)
                .map_err(err)?
                .map(|target| target.reference()));
        }
        if let Some(sent) = row.pending
            && let Some(candidate) =
                lure_pi_runtime::saved_session(&project, &storage, &sent.pi_id).map_err(err)?
            && let Some(target) = lure_pi_runtime::confirm_first_prompt(
                &project,
                &storage,
                candidate.path(),
                &sent.pi_id,
                &sent.prompt,
            )
            .map_err(err)?
        {
            drafts.finish(&id, &sent, true)?;
            return Ok(Some(target.reference()));
        }
        Ok(None)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draft_ipc_includes_editing_pending_and_saved_status_without_submission_payload() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let store = Drafts::new(root.path(), root.path()).unwrap();
        let id = Uuid::new_v4().to_string();
        let empty = Drafts::empty(id.clone(), project.clone());
        assert_eq!(serde_json::to_value(&empty).unwrap()["status"], "editing");
        let row = store.save(&project, &id, 0, "首次任务".into()).unwrap();
        let sent = store.prepare(&project, &id, row.version).unwrap();
        let pending = serde_json::to_value(store.read(&id).unwrap().unwrap()).unwrap();
        assert_eq!(pending["status"], "pending");
        assert!(pending.get("pending").is_none());
        store.finish(&id, &sent, true).unwrap();
        let saved = serde_json::to_value(store.read(&id).unwrap().unwrap()).unwrap();
        assert_eq!(saved["status"], "saved");
    }

    #[test]
    fn pending_run_title_is_bounded_and_not_persisted_with_the_submission() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let store = Drafts::new(root.path(), root.path()).unwrap();
        let id = Uuid::new_v4().to_string();
        let row = store
            .save(&project, &id, 0, format!("  {}", "语".repeat(180)))
            .unwrap();
        let sent = store.prepare(&project, &id, row.version).unwrap();
        assert_eq!(sent.title, "语".repeat(160));
        assert!(serde_json::to_value(&sent).unwrap().get("title").is_none());
        assert!(
            store
                .read(&id)
                .unwrap()
                .unwrap()
                .pending
                .unwrap()
                .title
                .is_empty()
        );
    }

    #[test]
    fn reopening_local_store_keeps_pending_submission_and_never_enqueues_it_again() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let id = Uuid::new_v4().to_string();
        let session_id;
        {
            let store = Drafts::new(root.path(), root.path()).unwrap();
            let saved = store.save(&project, &id, 0, "首次任务".into()).unwrap();
            assert!(store.save(&project, &id, 0, "迟到输入".into()).is_err());
            let submitted = store.prepare(&project, &id, saved.version).unwrap();
            session_id = submitted.pi_id;
        }
        let store = Drafts::new(root.path(), root.path()).unwrap();
        let row = store.read(&id).unwrap().unwrap();
        assert_eq!(row.text, "首次任务");
        assert_eq!(row.pending.as_ref().unwrap().pi_id, session_id);
        assert!(store.prepare(&project, &id, row.version).is_err());
        assert!(store.discard(&project, &id, row.version).is_err());
        store.finish(&id, &row.pending.unwrap(), true).unwrap();
        let row = store.read(&id).unwrap().unwrap();
        assert!(row.text.is_empty());
        assert_eq!(row.pi_id.as_deref(), Some(session_id.as_str()));
        store.discard(&project, &id, row.version).unwrap();
        assert!(store.read(&id).unwrap().is_none());
    }

    #[test]
    fn blank_draft_does_not_create_a_file_and_clearing_draft_releases_quota() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let store = Drafts::new(root.path(), root.path()).unwrap();
        let id = Uuid::new_v4().to_string();
        store.save(&project, &id, 0, String::new()).unwrap();
        assert!(store.rows().unwrap().is_empty());
        let row = store.save(&project, &id, 0, "待提交".into()).unwrap();
        store
            .save(&project, &id, row.version, String::new())
            .unwrap();
        assert!(store.rows().unwrap().is_empty());
    }

    #[test]
    fn attachment_survives_draft_reopen_and_discard_does_not_remove_other_files() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let staged = Attachments::new(root.path()).unwrap();
        let id = Uuid::new_v4().to_string();
        let image_id = staged.test_png();
        let version = {
            let store = Drafts::new(root.path(), root.path()).unwrap();
            store
                .attach(
                    &project,
                    &id,
                    0,
                    DraftImage {
                        id: image_id.clone(),
                        name: "截图".into(),
                        size: 15,
                    },
                    &staged,
                )
                .unwrap()
                .version
        };
        let store = Drafts::new(root.path(), root.path()).unwrap();
        let image_path = store.image_path(&id, &image_id).unwrap();
        assert!(image_path.is_file());
        let user_file = root.path().join("user.png");
        fs::write(&user_file, b"original").unwrap();
        store.discard(&project, &id, version).unwrap();
        assert!(!image_path.exists());
        assert_eq!(fs::read(user_file).unwrap(), b"original");
    }
}

#[cfg(all(test, unix))]
mod real_tests {
    use super::*;
    use std::{
        io::BufRead as _,
        net::TcpListener,
        os::unix::fs::PermissionsExt as _,
        process::Command,
        time::{Duration, Instant},
    };

    fn fixture_model(socket: TcpListener) -> std::thread::JoinHandle<()> {
        std::thread::spawn(move || {
            socket.set_nonblocking(true).unwrap();
            let deadline = Instant::now() + Duration::from_secs(20);
            let mut stream = loop {
                match socket.accept() {
                    Ok((stream, _)) => break stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(Instant::now() < deadline, "Pi 未调用回环模型");
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    Err(error) => panic!("{error}"),
                }
            };
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = std::io::BufReader::new(&mut stream);
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            assert!(length < 1024 * 1024);
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            assert!(String::from_utf8_lossy(&body).contains("synthetic first task"));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").unwrap();
            for (delta, finish) in [
                (
                    serde_json::json!({"role":"assistant","content":"answer from loopback"}),
                    None,
                ),
                (serde_json::json!({}), Some("stop")),
            ] {
                let chunk = serde_json::json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":delta,"finish_reason":finish}]});
                write!(stream, "data: {chunk}\n\n").unwrap();
            }
            stream.write_all(b"data: [DONE]\n\n").unwrap();
        })
    }

    #[test]
    #[ignore = "使用本机 Pi 和回环模型；不调用外部模型"]
    #[expect(
        clippy::too_many_lines,
        reason = "独立 Pi 首次提交集成测试包含进程与模型夹具"
    )]
    fn first_draft_creates_and_adopts_real_pi_session() {
        if std::env::var_os("LURE_NEW_DRAFT_CHILD").is_none() {
            let root = tempfile::tempdir().unwrap();
            let launcher = root.path().join("fixture-pi");
            fs::write(&launcher, "#!/bin/sh\nexec \"$LURE_REAL_PI_PATH\" --agent-dir \"$LURE_DRAFT_AGENT\" --offline --no-mcp --provider loopback --model fixture \"$@\"\n").unwrap();
            fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700)).unwrap();
            let result = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "drafts::real_tests::first_draft_creates_and_adopts_real_pi_session",
                    "--ignored",
                    "--nocapture",
                ])
                .env("LURE_NEW_DRAFT_CHILD", "1")
                .env("LURE_PI_PATH", launcher)
                .env("LURE_DRAFT_AGENT", root.path().join("agent"))
                .env(
                    "LURE_REAL_PI_PATH",
                    std::env::var_os("LURE_REAL_PI_PATH").expect("设置 LURE_REAL_PI_PATH"),
                )
                .env("NO_PROXY", "127.0.0.1")
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&result.stdout),
                String::from_utf8_lossy(&result.stderr)
            );
            return;
        }
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let agent = PathBuf::from(std::env::var_os("LURE_DRAFT_AGENT").unwrap());
        fs::create_dir(&agent).unwrap();
        let addr = socket.local_addr().unwrap();
        let models = serde_json::json!({"providers":{"loopback":{"baseUrl":format!("http://{addr}/v1"),"api":"openai-completions","apiKey":"synthetic-key","models":[{"id":"fixture","name":"Fixture","contextWindow":16384,"maxTokens":2048}]}}});
        fs::write(agent.join("models.json"), models.to_string()).unwrap();
        let model = fixture_model(socket);
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let storage = project.join("not-yet-created/pi-sessions");
        let drafts = Arc::new(Drafts::new(root.path(), root.path()).unwrap());
        let desktop = crate::bridge::Desktop::new().unwrap();
        let id = Uuid::new_v4().to_string();
        let row = drafts
            .save(&project, &id, 0, "synthetic first task".into())
            .unwrap();
        assert!(!storage.exists());
        let submission = drafts.prepare(&project, &id, row.version).unwrap();
        assert!(drafts.prepare(&project, &id, row.version).is_err());
        let intent = desktop.managed.prepare_open(&project).unwrap();
        desktop
            .managed
            .start_draft(
                &desktop.runtime,
                &intent,
                project.clone(),
                storage.clone(),
                &id,
                &submission,
                drafts.clone(),
            )
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        while drafts.read(&id).unwrap().unwrap().pi_id.is_none() {
            assert!(
                Instant::now() < deadline,
                "首条提交未确认落盘：{:?}",
                desktop.managed.test_terminal_messages(&desktop.runtime)
            );
            std::thread::sleep(Duration::from_millis(40));
        }
        assert!(drafts.read(&id).unwrap().unwrap().text.is_empty());
        let target = lure_pi_runtime::saved_session(&project, &storage, &submission.pi_id)
            .unwrap()
            .unwrap();
        let reference = target.reference();
        let runs =
            serde_json::to_value(desktop.managed.poll(&desktop.runtime, None).unwrap()).unwrap();
        assert_eq!(runs["active"][0]["reference"], reference);
        assert_eq!(runs["active"][0]["title"], "synthetic first task");
        assert_eq!(runs["active"][0]["isDraft"], false);
        let key = desktop
            .managed
            .open(
                &desktop.runtime,
                &intent,
                project.clone(),
                reference.clone(),
                target,
            )
            .unwrap();
        let target = lure_pi_runtime::resolve_session(&project, &storage, &reference).unwrap();
        assert_eq!(
            key,
            desktop
                .managed
                .open(
                    &desktop.runtime,
                    &intent,
                    project.clone(),
                    reference,
                    target
                )
                .unwrap()
        );
        model.join().unwrap();
        desktop.managed.close(None, Some(&project)).unwrap();
    }
}
