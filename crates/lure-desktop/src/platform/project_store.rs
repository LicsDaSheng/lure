//! YAML project DTOs and same-directory exclusive atomic replacement.
use crate::project_catalog::{
    ProjectCatalog, ProjectCatalogError, ProjectDirectory, ProjectEntry, ProjectRepository,
};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct CatalogFile {
    #[serde(default)]
    projects: Vec<ProjectRecord>,
}
#[derive(serde::Serialize, serde::Deserialize)]
struct ProjectRecord {
    #[serde(default)]
    name: String,
    path: PathBuf,
}

pub struct YamlProjectRepository {
    path: PathBuf,
}
impl YamlProjectRepository {
    #[must_use]
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    fn read_file(&self) -> Result<CatalogFile, ProjectCatalogError> {
        if !self.path.exists() {
            return Ok(CatalogFile::default());
        }
        let source = fs::read_to_string(&self.path).map_err(storage_error)?;
        serde_yaml::from_str(&source).map_err(storage_error)
    }
    fn backup_invalid(&self) -> Result<(), ProjectCatalogError> {
        if !self.path.exists() || self.read_file().is_ok() {
            return Ok(());
        }
        let parent = self
            .path
            .parent()
            .ok_or_else(|| storage_error("项目列表路径无父目录"))?;
        let mut backup = tempfile::Builder::new()
            .prefix("projects.yaml.bak-")
            .tempfile_in(parent)
            .map_err(storage_error)?;
        let mut original = fs::File::open(&self.path).map_err(storage_error)?;
        std::io::copy(&mut original, backup.as_file_mut()).map_err(storage_error)?;
        backup.as_file().sync_all().map_err(storage_error)?;
        backup.keep().map_err(storage_error)?;
        Ok(())
    }
}
fn storage_error(error: impl std::fmt::Display) -> ProjectCatalogError {
    ProjectCatalogError::Storage(format!("项目列表存储失败：{error}"))
}
impl ProjectRepository for YamlProjectRepository {
    fn load(&self) -> Result<ProjectCatalog, ProjectCatalogError> {
        let mut catalog = ProjectCatalog::default();
        // Compatibility: unavailable entries are still filtered; retaining them needs product approval.
        for record in self.read_file()?.projects {
            let Ok(directory) = ProjectDirectory::new(&record.path) else {
                continue;
            };
            if let Ok(candidate) = catalog.prepare_registration(ProjectEntry {
                name: record.name,
                directory,
            }) {
                catalog = candidate;
            }
        }
        Ok(catalog)
    }
    fn save(&self, catalog: &ProjectCatalog) -> Result<(), ProjectCatalogError> {
        let parent = self
            .path
            .parent()
            .ok_or_else(|| storage_error("项目列表路径无父目录"))?;
        if !parent.is_dir() {
            return Err(storage_error(
                "未检测到 Pi 配置目录，请先完成 Pi 安装与初始化",
            ));
        }
        // A failed backup must leave the original untouched.
        self.backup_invalid()?;
        let dto = CatalogFile {
            projects: catalog
                .entries()
                .iter()
                .map(|entry| ProjectRecord {
                    name: entry.name.clone(),
                    path: entry.path().to_path_buf(),
                })
                .collect(),
        };
        let yaml = serde_yaml::to_string(&dto).map_err(storage_error)?;
        let mut file = tempfile::Builder::new()
            .prefix(".lure-projects-")
            .tempfile_in(parent)
            .map_err(storage_error)?;
        file.write_all(yaml.as_bytes())
            .and_then(|()| file.as_file().sync_all())
            .map_err(storage_error)?;
        file.persist(&self.path).map_err(storage_error)?;
        Ok(())
    }
}
#[must_use]
pub fn projects_file_from_home(home: &Path) -> PathBuf {
    home.join(".pi").join("projects.yaml")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn load_filters_unavailable_and_canonical_duplicates_in_stable_order() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        fs::create_dir(&project).unwrap();
        let path = root.path().join("projects.yaml");
        let yaml = format!(
            "projects:\n - name: first\n   path: {}\n - name: duplicate\n   path: {}/.\n - path: {}/missing\n",
            project.display(),
            project.display(),
            root.path().display()
        );
        fs::write(&path, yaml).unwrap();
        let catalog = YamlProjectRepository::new(path).load().unwrap();
        assert_eq!(catalog.entries().len(), 1);
        assert_eq!(catalog.entries()[0].name, "first");
    }
    #[test]
    fn atomic_save_preserves_empty_name_and_does_not_create_pi_directory() {
        let root = tempfile::tempdir().unwrap();
        let catalog = ProjectCatalog::default()
            .prepare_registration(ProjectEntry {
                name: String::new(),
                directory: ProjectDirectory::new(root.path()).unwrap(),
            })
            .unwrap();
        let missing = YamlProjectRepository::new(root.path().join("missing/projects.yaml"));
        assert!(missing.save(&catalog).is_err());
        assert!(!root.path().join("missing").exists());
        let repository = YamlProjectRepository::new(root.path().join("projects.yaml"));
        repository.save(&catalog).unwrap();
        assert_eq!(repository.load().unwrap(), catalog);
        assert!(
            fs::read_to_string(&repository.path)
                .unwrap()
                .contains("name: ''")
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
    #[test]
    fn corrupt_backup_is_exclusive_and_preserves_original_bytes() {
        let root = tempfile::tempdir().unwrap();
        let repository = YamlProjectRepository::new(root.path().join("projects.yaml"));
        for _ in 0..2 {
            fs::write(&repository.path, "projects: [broken").unwrap();
            repository.save(&ProjectCatalog::default()).unwrap();
        }
        let backups: Vec<_> = fs::read_dir(root.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("projects.yaml.bak-")
            })
            .collect();
        assert_eq!(backups.len(), 2);
        for backup in backups {
            assert_eq!(
                fs::read_to_string(backup.path()).unwrap(),
                "projects: [broken"
            );
        }
    }
    #[test]
    fn backup_failure_never_replaces_the_original_path() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("projects.yaml");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("original"), "untouched").unwrap();
        let repository = YamlProjectRepository::new(path.clone());
        assert!(repository.save(&ProjectCatalog::default()).is_err());
        assert!(path.is_dir());
        assert_eq!(
            fs::read_to_string(path.join("original")).unwrap(),
            "untouched"
        );
    }
}
