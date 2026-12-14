//! Pi RPC 的可执行文件定位与登录 shell 环境策略。
use crate::env::{self, SpawnEnvResolver};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub(crate) enum PiLaunchError {
    #[error("无法创建环境运行时：{0}")]
    Environment(std::io::Error),
    #[error("工作目录无效：{0}")]
    Directory(std::io::Error),
    #[error("工作目录不是文件夹")]
    NotDirectory,
}

pub(crate) struct PiLaunchPlan {
    executable: PathBuf,
    directory: PathBuf,
    environment: env::EnvVars,
}
impl PiLaunchPlan {
    pub(crate) fn prepare(
        directory: &Path,
        resolver: &SpawnEnvResolver,
    ) -> Result<Self, PiLaunchError> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(PiLaunchError::Environment)?;
        Self::from_environment(
            directory,
            runtime.block_on(resolver.resolve()),
            std::env::var_os("LURE_PI_PATH"),
        )
    }
    fn from_environment(
        directory: &Path,
        environment: env::EnvVars,
        override_path: Option<OsString>,
    ) -> Result<Self, PiLaunchError> {
        let canonical = directory.canonicalize().map_err(PiLaunchError::Directory)?;
        if !canonical.is_dir() {
            return Err(PiLaunchError::NotDirectory);
        }
        if canonical != directory {
            return Err(PiLaunchError::Directory(std::io::Error::other(
                "工作目录身份已变化",
            )));
        }
        let environment = env::prune_host_terminal_marks(environment);
        let path = environment
            .iter()
            .find(|(key, _)| key == "PATH")
            .map_or(OsStr::new(""), |(_, value)| value.as_os_str());
        let executable = override_path
            .or_else(|| {
                environment
                    .iter()
                    .find(|(key, _)| key == "LURE_PI_PATH")
                    .map(|(_, value)| value.clone())
            })
            .map(PathBuf::from)
            .or_else(|| find_executable_in_path("pi", path, &canonical))
            .unwrap_or_else(|| PathBuf::from("pi"));
        Ok(Self {
            executable,
            directory: canonical,
            environment,
        })
    }
    pub(crate) fn resume_command(self, target: &crate::SessionTarget) -> tokio::process::Command {
        let mut command = self.rpc_command(Some(target.path()));
        command
            .args(["--no-extensions", "--session-dir"])
            .arg(target.storage());
        command
    }
    pub(crate) fn fresh_command(self, id: &str, storage: &Path) -> tokio::process::Command {
        let mut command = self.rpc_command(None);
        command
            .args(["--no-extensions", "--session-id", id, "--session-dir"])
            .arg(storage);
        command
    }
    pub(crate) fn codex_quota_command(self, model: &str) -> Option<tokio::process::Command> {
        if model.is_empty()
            || model.len() > 256
            || model.starts_with('-')
            || model.chars().any(char::is_control)
        {
            return None;
        }
        let env_path = |name: &str| {
            self.environment
                .iter()
                .find(|(key, value)| key == name && !value.is_empty())
                .map(|(_, value)| PathBuf::from(value))
        };
        let home = || {
            env_path("HOME")
                .or_else(|| env_path("USERPROFILE"))
                .filter(|path| path.is_absolute())
        };
        let agent = match env_path("PI_CODING_AGENT_DIR") {
            Some(path) if path.is_absolute() => path,
            Some(path) => home()?.join(path.strip_prefix("~").ok()?),
            None => home()?.join(".pi").join("agent"),
        }
        .canonicalize()
        .ok()?;
        // 仅使用全局 Pi 配置中已安装的额度扩展，不搜索项目或跟随扩展目录外的链接。
        let extension = agent.join("extensions").join("codex-quota.ts");
        if extension.canonicalize().ok()? != extension || !extension.is_file() {
            return None;
        }
        let mut command = self.rpc_command(None);
        command
            .current_dir(&agent)
            .arg("--agent-dir")
            .arg(&agent)
            .args([
                "--no-session",
                "--no-extensions",
                "--no-tools",
                "--no-mcp",
                "--no-skills",
                "--no-prompt-templates",
                "--no-themes",
                "--offline",
                "--provider",
                "openai-codex",
                "--model",
                model,
                "--extension",
            ])
            .arg(extension);
        Some(command)
    }
    pub(crate) fn rpc_command(self, session: Option<&Path>) -> tokio::process::Command {
        let mut command = tokio::process::Command::new(self.executable);
        command
            .current_dir(self.directory)
            .args(["--mode", "rpc"])
            .env_clear()
            .envs(self.environment);
        if let Some(session) = session {
            command.arg("--session").arg(session);
        }
        command
    }
}
fn find_executable_in_path(
    executable: &str,
    search_path: &OsStr,
    working_directory: &Path,
) -> Option<PathBuf> {
    std::env::split_paths(search_path)
        .map(|directory| working_directory.join(directory).join(executable))
        .find(|candidate| is_executable_file(candidate))
}
fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quota_query_loads_only_the_user_extension_without_opening_a_session() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        let agent = root.path().join("agent");
        std::fs::create_dir_all(project.join(".pi/extensions")).unwrap();
        std::fs::create_dir_all(agent.join("extensions")).unwrap();
        std::fs::write(project.join(".pi/extensions/codex-quota.ts"), "").unwrap();
        let plan = || {
            PiLaunchPlan::from_environment(
                &project.canonicalize().unwrap(),
                vec![("PI_CODING_AGENT_DIR".into(), agent.clone().into_os_string())],
                None,
            )
            .unwrap()
        };
        assert!(plan().codex_quota_command("gpt-fixture").is_none());
        let extension = agent.join("extensions/codex-quota.ts");
        std::fs::write(&extension, "").unwrap();
        let command = plan().codex_quota_command("gpt-fixture").unwrap();
        assert_eq!(
            command.as_std().get_current_dir(),
            Some(agent.canonicalize().unwrap().as_path())
        );
        let args = command.as_std().get_args().collect::<Vec<_>>();
        assert!(args.contains(&OsStr::new("--no-session")));
        assert!(args.contains(&OsStr::new("--no-extensions")));
        assert!(!args.contains(&OsStr::new("--session")));
        assert!(args.windows(2).any(|pair| pair
            == [
                OsStr::new("--extension"),
                extension.canonicalize().unwrap().as_os_str()
            ]));
        assert!(
            args.windows(2)
                .any(|pair| pair == ["--provider", "openai-codex"])
        );
        assert!(
            args.windows(2)
                .any(|pair| pair == ["--model", "gpt-fixture"])
        );
    }

    #[cfg(unix)]
    #[test]
    fn rpc_uses_final_path_and_explicit_override_without_terminal_capabilities() {
        use std::{fs, os::unix::fs::PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().canonicalize().unwrap();
        fs::create_dir(directory.join("bin")).unwrap();
        let executable = directory.join("bin/pi");
        fs::write(&executable, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        for (explicit, environment_override, expected) in [
            (None, None, executable),
            (
                None,
                Some("/environment/pi"),
                PathBuf::from("/environment/pi"),
            ),
            (
                Some("/explicit/pi"),
                Some("/environment/pi"),
                PathBuf::from("/explicit/pi"),
            ),
        ] {
            let mut environment: env::EnvVars = [
                ("PATH", "bin"),
                ("PI_PROGRAM_STATUS", "1"),
                ("KITTY_WINDOW_ID", "1"),
            ]
            .map(|(k, v)| (k.into(), v.into()))
            .into();
            if let Some(path) = environment_override {
                environment.push(("LURE_PI_PATH".into(), path.into()));
            }
            let plan =
                PiLaunchPlan::from_environment(&directory, environment, explicit.map(Into::into))
                    .unwrap();
            let command = plan.rpc_command(None);
            let command = command.as_std();
            assert_eq!(command.get_program(), expected);
            assert_eq!(command.get_args().collect::<Vec<_>>(), ["--mode", "rpc"]);
            assert_eq!(command.get_current_dir(), Some(directory.as_path()));
            for key in [
                "KITTY_WINDOW_ID",
                "PI_PROGRAM_STATUS",
                "PI_HYPERLINKS",
                "COLORTERM",
            ] {
                assert!(
                    !command
                        .get_envs()
                        .any(|(name, value)| name == key && value.is_some())
                );
            }
        }
    }
    #[test]
    fn missing_directory_is_rejected_before_launch() {
        let root = tempfile::tempdir().unwrap();
        assert!(matches!(
            PiLaunchPlan::from_environment(&root.path().join("missing"), vec![], None),
            Err(PiLaunchError::Directory(_))
        ));
    }
}
