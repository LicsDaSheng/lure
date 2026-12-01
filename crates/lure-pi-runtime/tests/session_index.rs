use lure_pi_runtime::SessionIndex;
use serde_json::json;
use std::{fs, sync::atomic::AtomicBool};

#[test]
fn list_is_read_only_scoped_and_tolerates_partial_tail() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    let storage = root.path().join("custom");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&storage).unwrap();
    let file = storage.join("one.jsonl");
    let body = format!(
        "{}\n{}\n{}\n{}\n{{",
        json!({"type":"session","version":3,"id":"same","cwd":project,"timestamp":"2026-01-01"}),
        json!({"type":"message","message":{"role":"user","content":[{"type":"text","text":"中文问题"}]}}),
        json!({"type":"session_info","name":"旧名称"}),
        json!({"type":"session_info","name":"新名称"})
    );
    fs::write(&file, &body).unwrap();
    fs::write(storage.join("copy.jsonl"), &body).unwrap();
    fs::write(storage.join("bad.jsonl"), "bad\n").unwrap();
    fs::write(
        storage.join("other.jsonl"),
        format!(
            "{}\n",
            json!({"type":"session","version":3,"id":"other","cwd":root.path(),"timestamp":"2026"})
        ),
    )
    .unwrap();
    let before = fs::metadata(&file).unwrap().modified().unwrap();
    let mut index = SessionIndex::default();
    let result = index
        .list(&project, &storage, &AtomicBool::new(false))
        .unwrap();
    assert_eq!(result.sessions.len(), 2);
    assert_eq!(result.skipped, 1);
    assert_eq!(result.sessions[0].name.as_deref(), Some("新名称"));
    assert_eq!(result.sessions[0].summary, "中文问题");
    assert_ne!(result.sessions[0].reference, result.sessions[1].reference);
    let reference = result
        .sessions
        .iter()
        .find(|s| {
            index.resolve(&s.reference, &project, &storage).unwrap() == file.canonicalize().unwrap()
        })
        .unwrap()
        .reference
        .clone();
    assert_eq!(fs::read_to_string(&file).unwrap(), body);
    assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), before);
    fs::write(
        &file,
        format!(
            "{}\n",
            json!({"type":"session","version":3,"id":"replaced","cwd":project,"timestamp":"2026"})
        ),
    )
    .unwrap();
    assert!(index.resolve(&reference, &project, &storage).is_err());
}

#[test]
fn cancellation_and_unavailable_directory_are_not_empty_history() {
    let root = tempfile::tempdir().unwrap();
    let mut index = SessionIndex::default();
    assert!(
        index
            .list(root.path(), root.path(), &AtomicBool::new(true))
            .is_err()
    );
    assert!(
        index
            .list(
                root.path(),
                &root.path().join("missing"),
                &AtomicBool::new(false)
            )
            .is_err()
    );
}

#[test]
fn unsupported_headers_bad_records_and_large_records_are_reported() {
    let root = tempfile::tempdir().unwrap();
    let storage = root.path().join("sessions");
    fs::create_dir(&storage).unwrap();
    let header =
        json!({"type":"session","version":3,"id":"empty","cwd":root.path(),"timestamp":"2026"});
    fs::write(storage.join("empty.jsonl"), format!("{header}\n")).unwrap();
    for (name, body) in [
        (
            "old",
            format!(
                "{}\n",
                json!({"type":"session","id":"old","cwd":root.path()})
            ),
        ),
        (
            "relative",
            format!(
                "{}\n",
                json!({"type":"session","version":3,"id":"relative","cwd":".","timestamp":"2026"})
            ),
        ),
        ("broken", format!("{header}\nnot json\n")),
        (
            "large",
            format!("{header}\n{}", "x".repeat(16 * 1024 * 1024 + 1)),
        ),
    ] {
        fs::write(storage.join(format!("{name}.jsonl")), body).unwrap();
    }
    let mut index = SessionIndex::default();
    let list = index
        .list(root.path(), &storage, &AtomicBool::new(false))
        .unwrap();
    assert_eq!(list.sessions.len(), 1);
    assert_eq!(list.skipped, 4);
    assert_eq!(list.sessions[0].message_count, 0);
    assert_eq!(list.sessions[0].summary, "");
    let reference = list.sessions[0].reference.clone();
    // 缓存失效后更新名称，引用保持稳定。
    fs::write(
        storage.join("empty.jsonl"),
        format!(
            "{header}\n{}\n",
            json!({"type":"session_info","name":"新名称"})
        ),
    )
    .unwrap();
    let refreshed = index
        .list(root.path(), &storage, &AtomicBool::new(false))
        .unwrap();
    assert_eq!(refreshed.sessions[0].reference, reference);
    assert_eq!(refreshed.sessions[0].name.as_deref(), Some("新名称"));
}

#[cfg(unix)]
#[test]
fn canonical_aliases_are_accepted_but_storage_symlinks_are_not_followed() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    let alias = root.path().join("alias");
    let storage = root.path().join("sessions");
    fs::create_dir(&project).unwrap();
    fs::create_dir(&storage).unwrap();
    symlink(&project, &alias).unwrap();
    let body = format!(
        "{}\n",
        json!({"type":"session","version":3,"id":"a","cwd":alias,"timestamp":"2026"})
    );
    fs::write(storage.join("a.jsonl"), &body).unwrap();
    fs::write(root.path().join("outside.jsonl"), body).unwrap();
    symlink(
        root.path().join("outside.jsonl"),
        storage.join("linked.jsonl"),
    )
    .unwrap();
    let mut index = SessionIndex::default();
    let result = index
        .list(&project, &storage, &AtomicBool::new(false))
        .unwrap();
    assert_eq!(result.sessions.len(), 1);
    assert_eq!(result.skipped, 1);
    assert!(
        index
            .resolve(&result.sessions[0].reference, &alias, &storage)
            .is_ok()
    );
}
