//! Pi v3 会话的只读目录索引。不读取正文供界面使用，不迁移旧格式。
//! 调用者在后台串行查询，并通过取消标记终止扫描。
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::{self, File, Metadata},
    io::{self, BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::SystemTime,
};

const MAX_RECORD: u64 = 16 * 1024 * 1024;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub reference: String,
    pub cwd: PathBuf,
    pub name: Option<String>,
    pub summary: String,
    pub created: String,
    pub modified: u64,
    pub message_count: usize,
}
#[derive(Default, Serialize)]
pub struct SessionList {
    pub sessions: Vec<SessionSummary>,
    pub skipped: usize,
    #[serde(rename = "currentReference")]
    pub current_reference: Option<String>,
    #[serde(rename = "nextCursor", skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}
#[derive(Clone, PartialEq, Eq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
    identity: (u64, u64),
}
fn stamp(metadata: &Metadata) -> Stamp {
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        (metadata.dev(), metadata.ino())
    };
    #[cfg(not(unix))]
    let identity = (0, 0);
    Stamp {
        size: metadata.len(),
        modified: metadata.modified().ok(),
        identity,
    }
}
struct Cached {
    stamp: Stamp,
    summary: SessionSummary,
}
/// 运行期索引；引用绑定文件身份和 Pi ID，不落盘。
#[derive(Default)]
pub struct SessionIndex {
    cache: HashMap<PathBuf, Cached>,
    references: HashMap<String, (PathBuf, String, (u64, u64))>,
    serial: u64,
}
fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
fn check_cancel(cancel: &AtomicBool) -> io::Result<()> {
    if cancel.load(Ordering::Acquire) {
        return Err(io::Error::new(io::ErrorKind::Interrupted, "列表读取已取消"));
    }
    Ok(())
}
impl SessionIndex {
    /// 查询指定存储目录内属于 canonical 项目的会话。
    ///
    /// # Errors
    /// 目录不可读、项目无法解析或取消时返回错误；单个坏文件计入 skipped。
    pub fn list(
        &mut self,
        project: &Path,
        storage: &Path,
        cancel: &AtomicBool,
    ) -> io::Result<SessionList> {
        check_cancel(cancel)?;
        let project = project.canonicalize()?;
        let storage = storage.canonicalize()?;
        let mut result = SessionList::default();
        let mut live = std::collections::HashSet::new();
        for entry in fs::read_dir(&storage)? {
            check_cancel(cancel)?;
            let Ok(entry) = entry else {
                result.skipped += 1;
                continue;
            };
            let path = entry.path();
            if path.extension().is_none_or(|ext| ext != "jsonl") {
                continue;
            }
            // 不跟随符号链接进入其他目录。
            let Ok(metadata) = fs::symlink_metadata(&path) else {
                result.skipped += 1;
                continue;
            };
            if !metadata.is_file() {
                result.skipped += 1;
                continue;
            }
            live.insert(path.clone());
            let current = stamp(&metadata);
            let parsed = if let Some(cached) = self
                .cache
                .get(&path)
                .filter(|cached| cached.stamp == current)
            {
                Ok(cached.summary.clone())
            } else {
                parse(&path, cancel)
            };
            match parsed {
                Ok(mut summary) => {
                    if summary.cwd != project {
                        continue;
                    }
                    let existing = self.references.iter().find(|(_, (p, id, identity))| {
                        p == &path && id == &summary.id && identity == &current.identity
                    });
                    summary.reference = if let Some((reference, _)) = existing {
                        reference.clone()
                    } else {
                        self.serial += 1;
                        let reference = format!("session-{}", self.serial);
                        self.references.insert(
                            reference.clone(),
                            (path.clone(), summary.id.clone(), current.identity),
                        );
                        reference
                    };
                    self.cache.insert(
                        path,
                        Cached {
                            stamp: current,
                            summary: summary.clone(),
                        },
                    );
                    result.sessions.push(summary);
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => return Err(error),
                Err(_) => result.skipped += 1,
            }
        }
        self.cache.retain(|path, _| live.contains(path));
        self.references
            .retain(|_, (path, _, _)| live.contains(path));
        result.sessions.sort_by(|a, b| {
            b.modified
                .cmp(&a.modified)
                .then_with(|| a.reference.cmp(&b.reference))
        });
        Ok(result)
    }

    /// 返回本次索引中指定文件的引用，不重新读取正文。
    #[must_use]
    pub fn reference_for_path(&self, path: &Path) -> Option<String> {
        self.cache
            .get(path)
            .map(|cached| cached.summary.reference.clone())
    }

    /// 切换前重新读取并校验引用、文件身份、项目及范围，不信任缓存。
    ///
    /// # Errors
    /// 已删除、替换、越界或损坏的目标均拒绝。
    pub fn resolve(&self, reference: &str, project: &Path, storage: &Path) -> io::Result<PathBuf> {
        let (path, id, identity) = self
            .references
            .get(reference)
            .ok_or_else(|| invalid("会话引用已失效，请刷新列表"))?;
        let metadata = fs::symlink_metadata(path)?;
        if !metadata.is_file()
            || stamp(&metadata).identity != *identity
            || path.parent() != Some(storage.canonicalize()?.as_path())
        {
            return Err(invalid("目标会话已移动或替换，请刷新列表"));
        }
        let summary = parse(path, &AtomicBool::new(false))?;
        if summary.id != *id || summary.cwd != project.canonicalize()? {
            return Err(invalid("目标会话已改变或不属于当前项目"));
        }
        Ok(path.clone())
    }
}
fn parse(path: &Path, cancel: &AtomicBool) -> io::Result<SessionSummary> {
    parse_summary(File::open(path)?, cancel, u64::MAX)
}

fn parse_summary(file: File, cancel: &AtomicBool, budget: u64) -> io::Result<SessionSummary> {
    let modified = file
        .metadata()?
        .modified()?
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut reader = BufReader::new(file.take(budget));
    let mut bytes = Vec::new();
    let mut summary: Option<SessionSummary> = None;
    loop {
        check_cancel(cancel)?;
        bytes.clear();
        let read = reader
            .by_ref()
            .take(MAX_RECORD + 1)
            .read_until(b'\n', &mut bytes)?;
        if read == 0 {
            break;
        }
        if read as u64 > MAX_RECORD {
            return Err(invalid("单条会话记录超过限制"));
        }
        // Pi 追加中的不完整尾行留待下次刷新。
        if bytes.last() != Some(&b'\n') {
            break;
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| invalid("会话记录损坏"))?;
        if let Some(summary) = summary.as_mut() {
            if value["type"] == "session_info" {
                summary.name = value["name"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.chars().take(512).collect());
            }
            if value["type"] == "message" {
                summary.message_count += 1;
                if summary.summary.is_empty() && value["message"]["role"] == "user" {
                    let content = &value["message"]["content"];
                    let text = content.as_str().map_or_else(
                        || {
                            content
                                .as_array()
                                .map(|blocks| {
                                    blocks
                                        .iter()
                                        .filter(|b| b["type"] == "text")
                                        .filter_map(|b| b["text"].as_str())
                                        .collect::<Vec<_>>()
                                        .join(" ")
                                })
                                .unwrap_or_default()
                        },
                        str::to_owned,
                    );
                    summary.summary = text
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .chars()
                        .take(160)
                        .collect();
                }
            }
        } else {
            let (id, cwd, created) = header(&value)?;
            summary = Some(SessionSummary {
                id,
                reference: String::new(),
                cwd,
                name: None,
                summary: String::new(),
                created,
                modified: u64::try_from(modified).unwrap_or(u64::MAX),
                message_count: 0,
            });
        }
    }
    summary.ok_or_else(|| invalid("会话头缺失"))
}

#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
struct FileIdentity {
    device_inode: (u64, u64),
    created: Option<SystemTime>,
}
impl From<&Metadata> for FileIdentity {
    fn from(metadata: &Metadata) -> Self {
        Self {
            device_inode: stamp(metadata).identity,
            created: metadata.created().ok(),
        }
    }
}

/// 已验证的 Pi 文件身份；只能从获准的范围解析得到。
#[derive(Clone, Debug)]
pub struct SessionTarget {
    path: PathBuf,
    storage: PathBuf,
    id: String,
    identity: FileIdentity,
}
impl SessionTarget {
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }
    #[must_use]
    pub fn id(&self) -> &str {
        &self.id
    }
    /// 生成当前应用实例可解析的文件引用。
    #[must_use]
    pub fn reference(&self) -> String {
        reference_for(&self.path, &self.id, self.identity)
    }
    pub(crate) fn storage(&self) -> &Path {
        &self.storage
    }

    /// 从已验证会话的前 256 KiB 提取短标题；没有名称时使用首条用户摘要。
    ///
    /// # Errors
    /// 文件无法读取、身份变化或已读取的记录损坏时返回错误。
    pub fn display_title(&self, project: &Path) -> io::Result<String> {
        let (file, identity) = open_identified(&self.path)?;
        if identity != self.identity {
            return Err(invalid("读取标题时会话文件已替换"));
        }
        let summary = parse_summary(file, &AtomicBool::new(false), 256 * 1024)?;
        if summary.id != self.id || summary.cwd != project {
            return Err(invalid("会话标题不属于当前项目或会话"));
        }
        Ok(summary
            .name
            .unwrap_or(summary.summary)
            .chars()
            .take(160)
            .collect())
    }

    /// 在进程启动前后以及回收前核对项目、文件及 Pi 会话 ID。
    /// # Errors
    /// 文件缺失、已替换、越界、会话标识变化或无法验证时返回错误。
    pub fn verify(&self, project: &Path) -> io::Result<()> {
        if self.storage.canonicalize()? != self.storage
            || self.path.parent() != Some(self.storage.as_path())
        {
            return Err(invalid("会话存储范围已改变"));
        }
        let (id, cwd, identity) = read_identity(&self.path)?;
        if id != self.id || cwd != project || identity != self.identity {
            return Err(invalid("会话文件已替换或身份已改变"));
        }
        Ok(())
    }
}

fn open_identified(path: &Path) -> io::Result<(File, FileIdentity)> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() {
        return Err(invalid("目标不是普通会话文件"));
    }
    let file = File::open(path)?;
    let identity = FileIdentity::from(&metadata);
    if identity.created.is_none() {
        return Err(invalid("文件系统无法核对会话文件的创建时间"));
    }
    if FileIdentity::from(&file.metadata()?) != identity {
        return Err(invalid("读取时会话文件已替换"));
    }
    Ok((file, identity))
}

fn read_identity(path: &Path) -> io::Result<(String, PathBuf, FileIdentity)> {
    let (file, identity) = open_identified(path)?;
    let mut bytes = Vec::new();
    BufReader::new(file)
        .take(64 * 1024)
        .read_until(b'\n', &mut bytes)?;
    if bytes.last() != Some(&b'\n') {
        return Err(invalid("会话头缺失或超限"));
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| invalid("会话头损坏"))?;
    let (id, cwd, _) = header(&value)?;
    Ok((id, cwd, identity))
}

fn header(value: &Value) -> io::Result<(String, PathBuf, String)> {
    if value["type"] != "session" || value["version"] != 3 {
        return Err(invalid("不支持的会话格式"));
    }
    let required = |key: &str, max| {
        value[key]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= max)
            .ok_or_else(|| invalid("会话头缺少必要字段或字段超限"))
    };
    let cwd = PathBuf::from(required("cwd", 8192)?);
    if !cwd.is_absolute() {
        return Err(invalid("无法确认会话归属"));
    }
    Ok((
        required("id", 256)?.to_owned(),
        cwd.canonicalize()?,
        required("timestamp", 128)?.to_owned(),
    ))
}

fn reference_for(path: &Path, id: &str, identity: FileIdentity) -> String {
    use std::{
        hash::{BuildHasher, RandomState},
        sync::OnceLock,
    };
    static SEAL: OnceLock<RandomState> = OnceLock::new();
    format!(
        "{:016x}",
        SEAL.get_or_init(RandomState::new)
            .hash_one((path, id, identity))
    )
}

/// 在获准范围内重新定位引用，不接受前端文件路径，不依赖列表缓存。
/// # Errors
/// 引用过期、会话身份有歧义或平台无法核对文件身份时返回错误。
pub fn resolve_session(
    project: &Path,
    storage: &Path,
    reference: &str,
) -> io::Result<SessionTarget> {
    if !cfg!(unix) {
        return Err(invalid("当前平台无法可靠确认会话文件身份"));
    }
    let project = project.canonicalize()?;
    let storage = storage.canonicalize()?;
    let scan = || -> io::Result<_> {
        Ok(fs::read_dir(&storage)?.filter_map(|entry| {
            let path = entry.ok()?.path();
            if path.extension()? != "jsonl" {
                return None;
            }
            let (id, cwd, identity) = read_identity(&path).ok()?;
            (cwd == project).then_some((path, id, identity))
        }))
    };
    let mut matches =
        scan()?.filter(|(path, id, identity)| reference_for(path, id, *identity) == reference);
    let (path, id, identity) = matches
        .next()
        .ok_or_else(|| invalid("会话引用已失效，请刷新历史"))?;
    if matches.next().is_some()
        || scan()?
            .filter(|(_, candidate, _)| candidate == &id)
            .take(2)
            .count()
            != 1
    {
        return Err(invalid("同项目内存在重复会话身份，无法自动恢复"));
    }
    let target = SessionTarget {
        path,
        storage,
        id,
        identity,
    };
    target.verify(&project)?;
    Ok(target)
}

fn summary_bytes(value: &SessionSummary) -> usize {
    value.name.as_ref().map_or(0, String::len)
        + value.summary.len()
        + value.created.len()
        + value.id.len()
        + value.reference.len()
}
/// 只保留一页候选项；每次扫描独立，无常驻索引。
/// # Errors
/// 目录不可读或分页引用无效时返回错误。
pub fn session_page(
    project: &Path,
    storage: &Path,
    cursor: Option<&str>,
) -> io::Result<SessionList> {
    const PAGE: usize = 100;
    const TEXT: usize = 64 * 1024;
    let project = project.canonicalize()?;
    let storage = storage.canonicalize()?;
    let cursor = cursor
        .map(|cursor| {
            let (time, key) = cursor
                .split_once(':')
                .ok_or_else(|| invalid("无效的历史分页引用"))?;
            let time = time
                .parse::<u64>()
                .map_err(|_| invalid("无效的历史分页引用"))?;
            if key.len() != 16 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(invalid("无效的历史分页引用"));
            }
            Ok((time, key))
        })
        .transpose()?;
    let mut result = SessionList::default();
    let mut top = std::collections::BTreeMap::new();
    let cancel = AtomicBool::new(false);
    for entry in fs::read_dir(storage)? {
        let Ok(entry) = entry else {
            result.skipped += 1;
            continue;
        };
        let path = entry.path();
        if path.extension().is_none_or(|ext| ext != "jsonl") {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            result.skipped += 1;
            continue;
        };
        if !metadata.is_file() {
            result.skipped += 1;
            continue;
        }
        let Ok(mut summary) = parse(&path, &cancel) else {
            result.skipped += 1;
            continue;
        };
        if summary.cwd != project {
            continue;
        }
        summary.reference = reference_for(&path, &summary.id, FileIdentity::from(&metadata));
        if cursor.is_some_and(|cursor| (summary.modified, summary.reference.as_str()) >= cursor) {
            continue;
        }
        top.insert((summary.modified, summary.reference.clone()), summary);
        if top.len() > PAGE + 1 {
            top.pop_first();
        }
    }
    let mut bytes = 0;
    for summary in top.into_values().rev() {
        bytes += summary_bytes(&summary);
        if bytes > TEXT || result.sessions.len() == PAGE {
            result.next_cursor = result
                .sessions
                .last()
                .map(|last| format!("{}:{}", last.modified, last.reference));
            break;
        }
        result.sessions.push(summary);
    }
    Ok(result)
}

#[cfg(all(test, unix))]
mod recovery_tests {
    use super::*;

    fn write_session(storage: &Path, project: &Path, file: &str, id: &str) -> PathBuf {
        let path = storage.join(file);
        let head = serde_json::json!({"type":"session","version":3,"id":id,"cwd":project,"timestamp":"2026-01-01"});
        fs::write(&path, format!("{head}\n")).unwrap();
        path
    }

    #[test]
    fn page_references_survive_queries_but_not_file_replacement() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let storage = project.join("sessions");
        fs::create_dir(&storage).unwrap();
        let file = write_session(&storage, &project, "one.jsonl", "one");
        let first = session_page(&project, &storage, None).unwrap();
        let reference = &first.sessions[0].reference;
        let target = resolve_session(&project, &storage, reference).unwrap();
        assert_eq!(target.path(), file);
        assert_eq!(target.id(), "one");
        fs::rename(&file, storage.join("old")).unwrap();
        write_session(&storage, &project, "one.jsonl", "one");
        assert!(resolve_session(&project, &storage, reference).is_err());
        assert!(target.verify(&project).is_err());
    }

    #[test]
    fn running_title_is_bounded_and_does_not_read_past_the_preview_prefix() {
        use std::io::Write as _;
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let path = write_session(&project, &project, "one.jsonl", "one");
        let mut file = File::options().append(true).open(&path).unwrap();
        let user = serde_json::json!({"type":"message","message":{"role":"user","content":"甲".repeat(200)}});
        let large = serde_json::json!({"type":"message","message":{"role":"assistant","content":"x".repeat(300_000)}});
        let late = serde_json::json!({"type":"session_info","name":"不读取后续正文"});
        writeln!(file, "{user}\n{large}\n{late}").unwrap();
        let page = session_page(&project, &project, None).unwrap();
        let target = resolve_session(&project, &project, &page.sessions[0].reference).unwrap();
        assert_eq!(target.display_title(&project).unwrap(), "甲".repeat(160));
    }

    #[test]
    fn running_title_prefers_a_saved_name_and_checks_file_identity() {
        use std::io::Write as _;
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        let path = write_session(&project, &project, "one.jsonl", "one");
        let mut file = File::options().append(true).open(&path).unwrap();
        let user = serde_json::json!({"type":"message","message":{"role":"user","content":"首条用户消息"}});
        let title = serde_json::json!({"type":"session_info","name":"已命名任务"});
        writeln!(file, "{user}\n{title}").unwrap();
        let page = session_page(&project, &project, None).unwrap();
        let target = resolve_session(&project, &project, &page.sessions[0].reference).unwrap();
        assert_eq!(target.display_title(&project).unwrap(), "已命名任务");
        fs::rename(&path, project.join("old")).unwrap();
        write_session(&project, &project, "one.jsonl", "one");
        assert!(target.display_title(&project).is_err());
    }

    #[test]
    fn duplicate_pi_ids_cannot_be_recovered() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        write_session(&project, &project, "one.jsonl", "same");
        write_session(&project, &project, "two.jsonl", "same");
        let page = session_page(&project, &project, None).unwrap();
        assert_eq!(page.sessions.len(), 2);
        for entry in page.sessions {
            assert!(resolve_session(&project, &project, &entry.reference).is_err());
        }
    }

    #[test]
    fn history_pages_bound_entries_and_text_without_skipping_entries() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap();
        for i in 0..125 {
            let file = write_session(&project, &project, &format!("{i}.jsonl"), &i.to_string());
            let title = serde_json::json!({"type":"session_info","name":"中文".repeat(256)});
            std::io::Write::write_all(
                &mut fs::OpenOptions::new().append(true).open(file).unwrap(),
                format!("{title}\n").as_bytes(),
            )
            .unwrap();
        }
        let mut cursor = None;
        let mut seen = std::collections::HashSet::new();
        loop {
            let page = session_page(&project, &project, cursor.as_deref()).unwrap();
            assert!(page.sessions.len() <= 100);
            assert!(page.sessions.iter().map(summary_bytes).sum::<usize>() <= 64 * 1024);
            for entry in page.sessions {
                assert!(seen.insert(entry.id));
            }
            cursor = page.next_cursor;
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(seen.len(), 125);
    }
}

#[cfg(all(test, unix))]
#[test]
fn first_submission_requires_matching_persisted_user_message() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    let path = project.join("new.jsonl");
    let head = serde_json::json!({"type":"session","version":3,"id":"fresh","cwd":project,"timestamp":"2026-01-01"});
    fs::write(&path, format!("{head}\n")).unwrap();
    assert!(
        confirm_first_prompt(&project, &project, &path, "fresh", "提交")
            .unwrap()
            .is_none()
    );
    let user = serde_json::json!({"type":"message","message":{"role":"user","content":"提交"}});
    fs::write(&path, format!("{head}\n{user}\n")).unwrap();
    assert!(confirm_first_prompt(&project, &project, &path, "fresh", "其他").is_err());
    assert!(
        confirm_first_prompt(&project, &project, &path, "fresh", "提交")
            .unwrap()
            .is_some()
    );
}

/// 定位项目中已保存的精确 Pi ID；缺失不等同于可以恢复。
/// # Errors
/// 存储不可读或身份有歧义时返回错误。
pub fn saved_session(
    project: &Path,
    storage: &Path,
    id: &str,
) -> io::Result<Option<SessionTarget>> {
    let storage = match storage.canonicalize() {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut found = None;
    for entry in fs::read_dir(&storage)? {
        let path = entry?.path();
        if path.extension().is_none_or(|ext| ext != "jsonl") {
            continue;
        }
        if let Ok((candidate, cwd, identity)) = read_identity(&path)
            && candidate == id
            && cwd == project
        {
            if found.is_some() {
                return Err(invalid("同项目存在重复会话 ID"));
            }
            found = Some(SessionTarget {
                path,
                storage: storage.clone(),
                id: candidate,
                identity,
            });
        }
    }
    Ok(found)
}

/// 只有原文件头与首条已落盘的用户正文均吻合，才确认首次提交。
/// # Errors
/// 报告的文件越界、身份冲突、正文不符或读取故障时拒绝确认。
pub fn confirm_first_prompt(
    project: &Path,
    storage: &Path,
    path: &Path,
    id: &str,
    prompt: &str,
) -> io::Result<Option<SessionTarget>> {
    let actual = match path.canonicalize() {
        Ok(actual) => actual,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let storage = storage.canonicalize()?;
    if actual.parent() != Some(storage.as_path()) {
        return Err(invalid("Pi 首次会话文件不在批准的存储范围"));
    }
    let (actual_id, cwd, identity) = read_identity(&actual)?;
    if actual_id != id || cwd != project {
        return Err(invalid("Pi 首次会话文件身份不符"));
    }
    let file = File::open(&actual)?;
    if FileIdentity::from(&file.metadata()?) != identity {
        return Err(invalid("会话文件已替换"));
    }
    let mut reader = BufReader::new(file).take(MAX_RECORD);
    let mut line = Vec::new();
    while reader.read_until(b'\n', &mut line)? != 0 {
        if line.last() != Some(&b'\n') {
            return Ok(None);
        }
        let entry: Value =
            serde_json::from_slice(&line).map_err(|_| invalid("无法读取首条会话记录"))?;
        line.clear();
        let message = &entry["message"];
        if entry["type"] != "message" || message["role"] != "user" {
            continue;
        }
        let content = &message["content"];
        let matches = content.as_str() == Some(prompt)
            || content.as_array().is_some_and(|blocks| {
                let mut rest = prompt;
                for block in blocks {
                    let Some(text) = block["text"].as_str().filter(|_| block["type"] == "text")
                    else {
                        return false;
                    };
                    let Some(next) = rest.strip_prefix(text) else {
                        return false;
                    };
                    rest = next;
                }
                rest.is_empty()
            });
        if !matches {
            return Err(invalid("已保存的首条用户消息与提交内容不符"));
        }
        let target = SessionTarget {
            path: actual,
            storage,
            id: actual_id,
            identity,
        };
        target.verify(project)?;
        let corroborated = saved_session(project, &target.storage, id)?;
        if corroborated.as_ref().is_none_or(|current| {
            current.path != target.path || current.identity != target.identity
        }) {
            return Err(invalid("首条消息落盘期间会话身份已改变"));
        }
        return Ok(Some(target));
    }
    Ok(None)
}
