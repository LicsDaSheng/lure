//! 与 Pi 连接无关的本地 Git 工作树摘要。
use serde::Serialize;
use std::{
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{process::Command, time::timeout};

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum GitStatus {
    NoRepo,
    Worktree {
        head: Head,
        upstream: Upstream,
        changes: Changes,
    },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Head {
    Branch { name: String, unborn: bool },
    Detached { commit: String },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Upstream {
    None,
    Unknown {
        name: String,
    },
    Tracked {
        name: String,
        ahead: u64,
        behind: u64,
    },
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct Changes {
    total: u64,
    staged: u64,
    unstaged: u64,
    untracked: u64,
    conflicts: u64,
}

#[derive(Debug, thiserror::Error)]
enum GitError {
    #[error("Git status timed out")]
    Timeout,
    #[error("Git could not be started: {0}")]
    Io(#[from] io::Error),
    #[error("Git status failed")]
    Exit,
    #[error("Unexpected Git status output")]
    InvalidOutput,
}

#[tauri::command]
pub(crate) async fn query_project_git(path: PathBuf) -> Result<GitStatus, String> {
    query(&path).await.map_err(|error| error.to_string())
}

async fn query(path: &Path) -> Result<GitStatus, GitError> {
    let mut command = Command::new("git");
    command
        .current_dir(path)
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v2",
            "--branch",
            "--ahead-behind",
            "--renames",
            "--untracked-files=all",
            "-z",
        ])
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    // 仓库、索引与命名空间由所选目录决定，不继承启动应用时的仓库定位变量。
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
    ] {
        command.env_remove(key);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let output = timeout(Duration::from_secs(5), command.output())
        .await
        .map_err(|_| GitError::Timeout)??;
    if !output.status.success() {
        return if output.stderr.starts_with(b"fatal: not a git repository (")
            || output
                .stderr
                .starts_with(b"fatal: this operation must be run in a work tree")
        {
            Ok(GitStatus::NoRepo)
        } else {
            Err(GitError::Exit)
        };
    }
    parse_status(&output.stdout)
}

fn parse_status(output: &[u8]) -> Result<GitStatus, GitError> {
    let (mut oid, mut branch, mut upstream, mut distance) = (None, None, None, None);
    let mut changes = Changes::default();
    // 用字节处理 NUL 分隔的记录；路径可能不是 UTF-8，也可能包含换行。
    let output = output.strip_suffix(b"\0").ok_or(GitError::InvalidOutput)?;
    let mut records = output.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        match record {
            [b'#', b' ', header @ ..] => {
                let header = String::from_utf8_lossy(header);
                if let Some(value) = header.strip_prefix("branch.oid ") {
                    oid = Some(value.to_owned());
                } else if let Some(value) = header.strip_prefix("branch.head ") {
                    branch = Some(value.to_owned());
                } else if let Some(value) = header.strip_prefix("branch.upstream ") {
                    upstream = Some(value.to_owned());
                } else if let Some(value) = header.strip_prefix("branch.ab ") {
                    distance = value.split_once(' ').and_then(|(ahead, behind)| {
                        Some((
                            ahead.strip_prefix('+')?.parse().ok()?,
                            behind.strip_prefix('-')?.parse().ok()?,
                        ))
                    });
                }
            }
            [kind @ (b'1' | b'2'), b' ', x, y, b' ', ..] => {
                if *kind == b'2' && records.next().is_none() {
                    return Err(GitError::InvalidOutput);
                }
                changes.total += 1;
                changes.staged += u64::from(*x != b'.');
                changes.unstaged += u64::from(*y != b'.');
            }
            [b'u', b' ', ..] => {
                changes.total += 1;
                changes.conflicts += 1;
            }
            [b'?', b' ', ..] => {
                changes.total += 1;
                changes.untracked += 1;
            }
            [b'!', b' ', ..] => {}
            _ => return Err(GitError::InvalidOutput),
        }
    }
    let oid = oid.ok_or(GitError::InvalidOutput)?;
    let head = match branch.ok_or(GitError::InvalidOutput)? {
        value if value == "(detached)" => Head::Detached {
            commit: oid.get(..7).ok_or(GitError::InvalidOutput)?.to_owned(),
        },
        name => Head::Branch {
            name,
            unborn: oid == "(initial)",
        },
    };
    let upstream = match (upstream, distance) {
        (Some(name), Some((ahead, behind))) => Upstream::Tracked {
            name,
            ahead,
            behind,
        },
        (Some(name), None) => Upstream::Unknown { name },
        (None, _) => Upstream::None,
    };
    Ok(GitStatus::Worktree {
        head,
        upstream,
        changes,
    })
}

#[cfg(test)]
mod tests;
