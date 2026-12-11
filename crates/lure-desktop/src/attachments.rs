//! 剪贴板附件以有限分片写入应用私有目录；草稿只拿不透明句柄。
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;

const CHUNK: usize = 64 * 1024;
const IMAGE: usize = 16 * 1024 * 1024;
const QUOTA: usize = 256 * 1024 * 1024;
struct Staged {
    file: tempfile::NamedTempFile,
    expected: usize,
    written: usize,
    mime: &'static str,
    complete: bool,
}
pub(crate) struct Attachments {
    files: Mutex<HashMap<String, Staged>>,
    _owner: fs::File,
    staging: tempfile::TempDir,
    sent: PathBuf,
}
impl Attachments {
    pub(crate) fn new(base: &Path) -> std::io::Result<Self> {
        fs::create_dir_all(base)?;
        for entry in fs::read_dir(base)?.flatten() {
            if !entry
                .file_name()
                .to_string_lossy()
                .starts_with("chat-staging-")
                || !entry.file_type().is_ok_and(|kind| kind.is_dir())
            {
                continue;
            }
            let candidate = entry.path();
            let marker = candidate.join(".owner");
            if !fs::symlink_metadata(&marker).is_ok_and(|metadata| metadata.is_file()) {
                continue;
            }
            if let Ok(owner) = fs::OpenOptions::new().read(true).write(true).open(marker)
                && owner.try_lock().is_ok()
            {
                // 只有拥有者退出（包括崩溃）后才能获得该锁；不触碰其他实例的草稿。
                drop(owner);
                let _ = fs::remove_dir_all(candidate);
            }
        }
        let staging = tempfile::Builder::new()
            .prefix("chat-staging-")
            .tempdir_in(base)?;
        let owner = fs::OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(staging.path().join(".owner"))?;
        owner.try_lock()?;
        Ok(Self {
            files: Mutex::default(),
            _owner: owner,
            staging,
            sent: base.join("chat-images"),
        })
    }
    pub(crate) fn discard_unsubmitted(&self) -> Result<(), String> {
        self.files.lock().map_err(string)?.clear();
        Ok(())
    }
    fn begin(&self, size: usize, mime: &str) -> Result<String, String> {
        let (format, extension) = match mime {
            "image/png" => ("image/png", "png"),
            "image/jpeg" => ("image/jpeg", "jpeg"),
            "image/gif" => ("image/gif", "gif"),
            "image/webp" => ("image/webp", "webp"),
            "image/bmp" => ("image/bmp", "bmp"),
            _ => return Err("不支持的图片类型".into()),
        };
        let mut files = self.files.lock().map_err(string)?;
        if size == 0 || size > IMAGE {
            return Err("图片必须不超过 16 MiB".into());
        }
        if files.len() >= 128
            || files.values().map(|file| file.expected).sum::<usize>() + size > QUOTA
        {
            return Err("未提交图片已达暂存配额，原草稿未受影响".into());
        }
        let file = tempfile::Builder::new()
            .prefix("clipboard-")
            .suffix(&format!(".{extension}"))
            .rand_bytes(18)
            .tempfile_in(self.staging.path())
            .map_err(string)?;
        let key = file
            .path()
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("无法创建附件句柄")?
            .to_owned();
        files.insert(
            key.clone(),
            Staged {
                file,
                expected: size,
                written: 0,
                mime: format,
                complete: false,
            },
        );
        Ok(key)
    }
    fn write(&self, id: &str, data: &str, offset: usize) -> Result<(), String> {
        if data.len() > CHUNK.div_ceil(3) * 4 {
            return Err("附件分片超限".into());
        }
        let bytes = STANDARD.decode(data).map_err(string)?;
        let mut files = self.files.lock().map_err(string)?;
        let entry = files.get_mut(id).ok_or("附件句柄已失效")?;
        if offset != entry.written
            || bytes.is_empty()
            || bytes.len() > CHUNK
            || bytes.len() + offset > entry.expected
            || entry.complete
        {
            return Err("附件分片不匹配".into());
        }
        if let Err(error) = entry.file.write_all(&bytes) {
            files.remove(id);
            return Err(error.to_string());
        }
        entry.written += bytes.len();
        Ok(())
    }
    fn finish(&self, id: &str) -> Result<(), String> {
        let mut files = self.files.lock().map_err(string)?;
        let entry = files.get_mut(id).ok_or("附件句柄已失效")?;
        let mut bytes = [0; 12];
        if entry.written != entry.expected {
            return Err("图片未完整暂存".into());
        }
        entry.file.rewind().map_err(string)?;
        let n = (&mut entry.file)
            .take(12)
            .read(&mut bytes)
            .map_err(string)?;
        if crate::image_preview::mime(&bytes[..n]) != Some(entry.mime) {
            return Err("图片内容与类型不符".into());
        }
        entry.complete = true;
        Ok(())
    }
    #[cfg(test)]
    pub(crate) fn test_png(&self) -> String {
        let bytes = b"\x89PNG\r\n\x1a\nfixture";
        let id = self.begin(bytes.len(), "image/png").unwrap();
        self.write(&id, &STANDARD.encode(bytes), 0).unwrap();
        self.finish(&id).unwrap();
        id
    }
    pub(crate) fn save_to(&self, id: &str, path: &Path, size: u64) -> Result<(), String> {
        let mut files = self.files.lock().map_err(string)?;
        let entry = files
            .get_mut(id)
            .filter(|entry| entry.complete && entry.expected as u64 == size)
            .ok_or("附件尚未完整暂存")?;
        entry.file.rewind().map_err(string)?;
        let parent = path.parent().ok_or("附件目标目录无效")?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(string)?;
        if std::io::copy(&mut (&mut entry.file).take(size + 1), &mut temp).map_err(string)? != size
        {
            return Err("附件大小发生变化".into());
        }
        temp.as_file().sync_all().map_err(string)?;
        temp.persist_noclobber(path).map_err(string)?;
        files.remove(id);
        Ok(())
    }
    fn promote(&self, id: &str) -> Result<PathBuf, String> {
        let mut files = self.files.lock().map_err(string)?;
        if !files.get(id).is_some_and(|entry| entry.complete) {
            return Err("附件未完整暂存".into());
        }
        fs::create_dir_all(&self.sent).map_err(string)?;
        let path = self.sent.join(id);
        let mut entry = files.remove(id).ok_or("附件句柄已失效")?;
        match entry.file.persist_noclobber(&path) {
            Ok(_) => Ok(path),
            Err(error) => {
                entry.file = error.file;
                files.insert(id.to_owned(), entry);
                Err(error.error.to_string())
            }
        }
    }
    fn preview_path(&self, id: &str) -> Result<PathBuf, String> {
        self.files
            .lock()
            .map_err(string)?
            .get(id)
            .filter(|entry| entry.complete)
            .map(|entry| entry.file.path().to_owned())
            .ok_or_else(|| "附件暂存预览已不可用".into())
    }
    fn release(&self, id: &str) -> Result<(), String> {
        self.files.lock().map_err(string)?.remove(id);
        Ok(())
    }
}
fn string(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn begin_clipboard_image(
    size: usize,
    mime: String,
    store: State<'_, std::sync::Arc<Attachments>>,
) -> Result<String, String> {
    store.begin(size, &mime)
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn write_clipboard_image(
    id: String,
    data: String,
    offset: usize,
    store: State<'_, std::sync::Arc<Attachments>>,
) -> Result<(), String> {
    store.write(&id, &data, offset)
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn finish_clipboard_image(
    id: String,
    store: State<'_, std::sync::Arc<Attachments>>,
) -> Result<(), String> {
    store.finish(&id)
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn promote_clipboard_image(
    id: String,
    store: State<'_, std::sync::Arc<Attachments>>,
) -> Result<PathBuf, String> {
    store.promote(&id)
}
#[tauri::command]
#[expect(clippy::needless_pass_by_value, reason = "Tauri 参数需拥有所有权")]
pub(crate) fn release_clipboard_image(
    id: String,
    store: State<'_, std::sync::Arc<Attachments>>,
) -> Result<(), String> {
    store.release(&id)
}

#[tauri::command]
pub(crate) async fn read_attachment_preview(
    id: String,
    store: State<'_, std::sync::Arc<Attachments>>,
) -> Result<String, String> {
    let path = store.preview_path(&id)?;
    tauri::async_runtime::spawn_blocking(move || crate::image_preview::thumbnail(&path))
        .await
        .map_err(string)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn staged_chunks_must_match_and_promoted_files_survive_release() {
        let root = tempfile::tempdir().unwrap();
        let store = Attachments::new(root.path()).unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nfixture";
        let id = store.begin(bytes.len(), "image/png").unwrap();
        assert!(store.write(&id, &STANDARD.encode(bytes), 1).is_err());
        store.write(&id, &STANDARD.encode(&bytes[..5]), 0).unwrap();
        assert!(store.finish(&id).is_err());
        store.write(&id, &STANDARD.encode(&bytes[5..]), 5).unwrap();
        store.finish(&id).unwrap();
        let path = store.promote(&id).unwrap();
        store.release(&id).unwrap();
        assert_eq!(fs::read(path).unwrap(), bytes);
        let expired = store.begin(bytes.len(), "image/png").unwrap();
        store.release(&expired).unwrap();
        assert!(!store.staging.path().join(expired).exists());
    }
    #[test]
    fn quota_includes_partial_uploads_and_startup_skips_other_live_instances() {
        let root = tempfile::tempdir().unwrap();
        let first = Attachments::new(root.path()).unwrap();
        for _ in 0..16 {
            first.begin(IMAGE, "image/png").unwrap();
        }
        assert!(first.begin(1, "image/png").is_err());
        let orphan = root.path().join("chat-staging-orphan");
        fs::create_dir(&orphan).unwrap();
        fs::write(orphan.join(".owner"), "").unwrap();
        fs::write(orphan.join("clipped.png"), "orphan").unwrap();
        let second = Attachments::new(root.path()).unwrap();
        assert!(first.staging.path().exists());
        assert!(second.staging.path().exists());
        assert!(!orphan.exists());
    }
}
