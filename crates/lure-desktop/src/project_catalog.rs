//! Registered local directories. No YAML, process or GPUI dependencies.
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct ProjectDirectory(PathBuf);
impl ProjectDirectory {
    /// Validate and canonicalize directory identity. Launch must validate again.
    /// # Errors
    /// Returns `InvalidDirectory` if the path is unavailable or not a directory.
    pub fn new(path: &Path) -> Result<Self, ProjectCatalogError> {
        let canonical = path
            .canonicalize()
            .map_err(|error| ProjectCatalogError::InvalidDirectory(error.to_string()))?;
        if !canonical.is_dir() {
            return Err(ProjectCatalogError::InvalidDirectory(
                "工作目录不是文件夹".into(),
            ));
        }
        Ok(Self(canonical))
    }
    pub(crate) fn into_path(self) -> PathBuf {
        self.0
    }
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.0
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectEntry {
    pub name: String,
    pub directory: ProjectDirectory,
}
impl ProjectEntry {
    #[must_use]
    pub fn path(&self) -> &Path {
        self.directory.path()
    }
    #[must_use]
    pub fn display_name(&self) -> String {
        if !self.name.is_empty() {
            return self.name.clone();
        }
        self.path()
            .file_name()
            .and_then(|name| name.to_str())
            .map_or_else(|| self.path().display().to_string(), ToOwned::to_owned)
    }
}
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProjectCatalog {
    entries: Vec<ProjectEntry>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectCatalogError {
    InvalidDirectory(String),
    DuplicateDirectory,
    Storage(String),
}
impl std::fmt::Display for ProjectCatalogError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidDirectory(message) => write!(f, "工作目录无效：{message}"),
            Self::DuplicateDirectory => f.write_str("该项目已存在"),
            Self::Storage(message) => f.write_str(message),
        }
    }
}
impl std::error::Error for ProjectCatalogError {}
impl ProjectCatalog {
    #[must_use]
    pub fn entries(&self) -> &[ProjectEntry] {
        &self.entries
    }
    /// Prepare a candidate without mutating the committed catalog.
    /// # Errors
    /// Rejects canonical aliases already registered.
    pub fn prepare_registration(&self, entry: ProjectEntry) -> Result<Self, ProjectCatalogError> {
        if self
            .entries
            .iter()
            .any(|existing| existing.directory == entry.directory)
        {
            return Err(ProjectCatalogError::DuplicateDirectory);
        }
        let mut candidate = self.clone();
        candidate.entries.push(entry);
        Ok(candidate)
    }
}
/// Persistence port; implementations own format, backup and atomic replacement policy.
pub trait ProjectRepository {
    /// # Errors
    /// Returns storage or format diagnostics.
    fn load(&self) -> Result<ProjectCatalog, ProjectCatalogError>;
    /// # Errors
    /// Returns a diagnostic without committing in-memory state on failure.
    fn save(&self, catalog: &ProjectCatalog) -> Result<(), ProjectCatalogError>;
}
