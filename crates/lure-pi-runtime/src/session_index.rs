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
    let file = File::open(path)?;
    let modified = file
        .metadata()?
        .modified()?
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut reader = BufReader::new(file);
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
            if value["type"] != "session" || value["version"] != 3 {
                return Err(invalid("不支持的会话格式"));
            }
            let required = |key: &str| {
                value[key]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| invalid("会话头缺少必要字段"))
            };
            let cwd = PathBuf::from(required("cwd")?);
            if !cwd.is_absolute() {
                return Err(invalid("无法确认会话归属"));
            }
            summary = Some(SessionSummary {
                id: required("id")?.to_owned(),
                reference: String::new(),
                cwd: cwd.canonicalize()?,
                name: None,
                summary: String::new(),
                created: required("timestamp")?.to_owned(),
                modified: u64::try_from(modified).unwrap_or(u64::MAX),
                message_count: 0,
            });
        }
    }
    summary.ok_or_else(|| invalid("会话头缺失"))
}
