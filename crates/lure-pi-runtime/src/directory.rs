//! Process-wide canonical directory reservations, released only by confirmed reaping.
use crate::RuntimeError;
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
type Reservations = BTreeSet<(PathBuf, Option<String>)>;
static RESERVED: OnceLock<Mutex<Reservations>> = OnceLock::new();
pub(crate) struct DirectoryLease {
    pub(crate) path: PathBuf,
    session: Option<String>,
}
impl DirectoryLease {
    pub(crate) fn acquire(path: &Path) -> Result<Self, RuntimeError> {
        Self::acquire_session(path, None)
    }
    pub(crate) fn acquire_session(
        path: &Path,
        session: Option<&str>,
    ) -> Result<Self, RuntimeError> {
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
        let session = session.map(str::to_owned);
        if reserved
            .iter()
            .any(|(dir, id)| *dir == path && (id.is_none() || session.is_none() || id == &session))
        {
            return Err(RuntimeError::DirectoryBusy);
        }
        reserved.insert((path.clone(), session.clone()));
        Ok(Self { path, session })
    }
    // No releasing Drop: panic, lost worker/reaper, and unknown rollback all quarantine.
    pub(crate) fn release_confirmed(self) {
        if let Ok(mut reserved) = RESERVED.get_or_init(Mutex::default).lock() {
            reserved.remove(&(self.path, self.session));
        }
    }
}
