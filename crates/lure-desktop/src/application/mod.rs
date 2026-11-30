//! Application use cases and desktop-specific input routing.
pub mod sessions;
use crate::project_catalog::{
    ProjectCatalog, ProjectCatalogError, ProjectEntry, ProjectRepository,
};

/// Persist a candidate before committing memory. The caller opens only after success.
/// # Errors
/// Returns validation or persistence diagnostics without changing the committed catalog.
pub fn register_project(
    catalog: &mut ProjectCatalog,
    entry: ProjectEntry,
    repository: &impl ProjectRepository,
) -> Result<(), ProjectCatalogError> {
    let candidate = catalog.prepare_registration(entry)?;
    repository.save(&candidate)?;
    *catalog = candidate;
    Ok(())
}

#[must_use]
pub fn pi_command(input: &crate::input::KeyInput) -> Option<Vec<u8>> {
    let modifiers = input.modifiers;
    if !modifiers.control || modifiers.alt || modifiers.shift || modifiers.platform {
        return None;
    }
    match input.key.to_ascii_lowercase().as_str() {
        "n" => Some(b"/new\r".to_vec()),
        "r" => Some(b"/resume\r".to_vec()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_catalog::ProjectDirectory;
    struct RejectSave;
    impl ProjectRepository for RejectSave {
        fn load(&self) -> Result<ProjectCatalog, ProjectCatalogError> {
            Ok(ProjectCatalog::default())
        }
        fn save(&self, _: &ProjectCatalog) -> Result<(), ProjectCatalogError> {
            Err(ProjectCatalogError::Storage("denied".into()))
        }
    }
    #[test]
    fn failed_save_does_not_commit_candidate() {
        let root = tempfile::tempdir().unwrap();
        let entry = ProjectEntry {
            name: String::new(),
            directory: ProjectDirectory::new(root.path()).unwrap(),
        };
        assert_eq!(
            entry.display_name(),
            root.path().file_name().unwrap().to_string_lossy()
        );
        let mut catalog = ProjectCatalog::default();
        assert!(register_project(&mut catalog, entry, &RejectSave).is_err());
        assert!(catalog.entries().is_empty());
    }
    #[cfg(unix)]
    #[test]
    fn symbolic_link_alias_cannot_register_twice() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("project");
        std::fs::create_dir(&path).unwrap();
        let alias = root.path().join("alias");
        std::os::unix::fs::symlink(&path, &alias).unwrap();
        let catalog = ProjectCatalog::default()
            .prepare_registration(ProjectEntry {
                name: "first".into(),
                directory: ProjectDirectory::new(&path).unwrap(),
            })
            .unwrap();
        assert_eq!(
            catalog.prepare_registration(ProjectEntry {
                name: "second".into(),
                directory: ProjectDirectory::new(&alias).unwrap()
            }),
            Err(ProjectCatalogError::DuplicateDirectory)
        );
    }
}
