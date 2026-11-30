//! Identity and directory ownership for desktop terminal sessions (not Pi conversations).

mod model;
pub use model::{
    ExitInfo, FailureStage, Lifecycle, SessionEvent, SessionFailure, SessionPhase, SessionSnapshot,
    TerminalSession,
};

use crate::project_catalog::ProjectDirectory;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TerminalSessionId(u64);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ProcessGeneration(u64);

impl ProcessGeneration {
    #[must_use]
    pub fn next(self) -> Self {
        Self(self.0 + 1)
    }
}

/// A directory remains reserved until explicitly closed, including after process exit.
pub struct SessionRegistry<T> {
    directories: BTreeMap<PathBuf, TerminalSessionId>,
    sessions: BTreeMap<TerminalSessionId, T>,
}

impl<T> Default for SessionRegistry<T> {
    fn default() -> Self {
        Self {
            directories: BTreeMap::new(),
            sessions: BTreeMap::new(),
        }
    }
}

impl<T> SessionRegistry<T> {
    pub fn open_or_get(
        &mut self,
        directory: ProjectDirectory,
        create: impl FnOnce(TerminalSessionId) -> T,
    ) -> (TerminalSessionId, bool) {
        let directory = directory.into_path();
        if let Some(id) = self.directories.get(&directory) {
            return (*id, false);
        }
        let id = TerminalSessionId(NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed));
        self.sessions.insert(id, create(id));
        self.directories.insert(directory, id);
        (id, true)
    }
    #[must_use]
    pub fn get(&self, id: TerminalSessionId) -> Option<&T> {
        self.sessions.get(&id)
    }
    pub fn get_mut(&mut self, id: TerminalSessionId) -> Option<&mut T> {
        self.sessions.get_mut(&id)
    }
    #[must_use]
    pub fn for_directory(&self, directory: &Path) -> Option<&T> {
        self.directories
            .get(directory)
            .and_then(|id| self.sessions.get(id))
    }
    pub fn values(&self) -> impl Iterator<Item = &T> {
        self.sessions.values()
    }
    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut T> {
        self.sessions.values_mut()
    }
    /// Clear open sessions without reusing IDs from queued messages.
    pub fn clear(&mut self) {
        self.directories.clear();
        self.sessions.clear();
    }
    pub fn close(&mut self, id: TerminalSessionId) -> Option<T> {
        self.directories.retain(|_, value| *value != id);
        self.sessions.remove(&id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opening_reuses_starting_running_and_exited_sessions_until_close() {
        let mut registry = SessionRegistry::default();
        let root = tempfile::tempdir().unwrap();
        let path = ProjectDirectory::new(root.path()).unwrap();
        let (id, created) = registry.open_or_get(path.clone(), |_| "starting");
        assert!(created);
        for state in ["starting", "running", "exited"] {
            *registry.get_mut(id).unwrap() = state;
            assert_eq!(
                registry.open_or_get(path.clone(), |_| panic!("duplicate launch")),
                (id, false)
            );
        }
        assert_eq!(registry.close(id), Some("exited"));
        assert_eq!(registry.close(id), None);
        let (new, created) = registry.open_or_get(path, |_| "starting");
        assert!(created);
        assert_ne!(id, new);
    }
    #[test]
    fn view_selection_does_not_move_or_stop_sessions() {
        let mut registry = SessionRegistry::default();
        let (first, _) = registry.open_or_get(
            ProjectDirectory::new(tempfile::tempdir().unwrap().path()).unwrap(),
            |_| vec![1],
        );
        let (second, _) = registry.open_or_get(
            ProjectDirectory::new(tempfile::tempdir().unwrap().path()).unwrap(),
            |_| vec![2],
        );
        for selected in [Some(first), None, Some(second), Some(first)] {
            if let Some(id) = selected {
                assert!(registry.get(id).is_some());
            }
            assert_eq!(registry.values().count(), 2);
        }
        registry.close(first);
        assert_eq!(registry.get(second), Some(&vec![2]));
    }
}
