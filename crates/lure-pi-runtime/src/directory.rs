//! Process-wide canonical directory reservations, released only by confirmed reaping.
use crate::RuntimeError;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
static RESERVED: OnceLock<Mutex<BTreeSet<PathBuf>>> = OnceLock::new();
pub(crate) struct DirectoryLease {
    pub(crate) path: PathBuf,
}
impl DirectoryLease {
    pub(crate) fn acquire(path: &Path) -> Result<Self, RuntimeError> {
        let path = path
            .canonicalize()
            .map_err(|e| RuntimeError::Directory(e.to_string()))?;
        if !path.is_dir() {
            return Err(RuntimeError::Directory("工作目录不是文件夹".into()));
        }
        let mut reserved = RESERVED
            .get_or_init(Mutex::default)
            .lock()
            .map_err(|_| RuntimeError::Directory("目录资源锁损坏".into()))?;
        if !reserved.insert(path.clone()) {
            return Err(RuntimeError::DirectoryBusy);
        }
        Ok(Self { path })
    }
    // No releasing Drop: panic, lost worker/reaper, and unknown rollback all quarantine.
    pub(crate) fn release_confirmed(self) {
        if let Ok(mut reserved) = RESERVED.get_or_init(Mutex::default).lock() {
            reserved.remove(&self.path);
        }
    }
}
