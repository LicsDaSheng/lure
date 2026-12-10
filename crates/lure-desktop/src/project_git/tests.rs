use super::*;
use std::{fs, process::Command};

fn git(path: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args([
            "-c",
            "user.name=Lure",
            "-c",
            "user.email=lure@example.test",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .current_dir(path)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[tokio::test]
async fn 查询子目录仍报告整个仓库并区分暂存未暂存和未跟踪() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    assert_eq!(query(path).await.unwrap(), GitStatus::NoRepo);
    git(path, &["init", "--initial-branch=main"]);
    fs::create_dir(path.join("sub")).unwrap();
    fs::write(path.join("tracked"), "first\n").unwrap();
    git(path, &["add", "tracked"]);
    assert!(matches!(
        query(path).await.unwrap(),
        GitStatus::Worktree {
            head: Head::Branch { unborn: true, .. },
            upstream: Upstream::None,
            ..
        }
    ));
    git(path, &["commit", "-m", "initial"]);
    git(
        path,
        &["remote", "add", "origin", "https://example.invalid/repo"],
    );
    git(path, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(path, &["branch", "--set-upstream-to=origin/main"]);
    git(path, &["commit", "--allow-empty", "-m", "ahead"]);
    fs::write(path.join("tracked"), "second\n").unwrap();
    git(path, &["add", "tracked"]);
    fs::write(path.join("tracked"), "third\n").unwrap();
    fs::write(path.join("new file"), "untracked\n").unwrap();
    assert_eq!(
        query(&path.join("sub")).await.unwrap(),
        GitStatus::Worktree {
            head: Head::Branch {
                name: "main".into(),
                unborn: false
            },
            upstream: Upstream::Tracked {
                name: "origin/main".into(),
                ahead: 1,
                behind: 0
            },
            changes: Changes {
                total: 2,
                staged: 1,
                unstaged: 1,
                untracked: 1,
                conflicts: 0
            },
        }
    );
    git(path, &["update-ref", "-d", "refs/remotes/origin/main"]);
    assert!(matches!(query(path).await.unwrap(), GitStatus::Worktree {
        upstream: Upstream::Unknown { name }, ..
    } if name == "origin/main"));
    git(path, &["checkout", "--detach"]);
    assert!(matches!(query(path).await.unwrap(), GitStatus::Worktree {
        head: Head::Detached { commit }, upstream: Upstream::None, ..
    } if commit.len() == 7));
}

#[test]
fn 重命名的原始路径不算记录且冲突单独计数() {
    let status = parse_status(
        b"# branch.oid 1234567890\0# branch.head main\0# branch.upstream origin/main\0\
        2 R. N... 100644 100644 100644 a b R100 new\0? looks-untracked\0\
        u UU N... 100644 100644 100644 100644 a b c conflict\0? really-untracked\0",
    )
    .unwrap();
    assert_eq!(
        status,
        GitStatus::Worktree {
            head: Head::Branch {
                name: "main".into(),
                unborn: false
            },
            upstream: Upstream::Unknown {
                name: "origin/main".into()
            },
            changes: Changes {
                total: 3,
                staged: 1,
                unstaged: 0,
                untracked: 1,
                conflicts: 1
            },
        }
    );
}
