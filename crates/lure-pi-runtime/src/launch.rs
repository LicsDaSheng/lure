//! Pi-specific environment and ordinary interactive launch policy.
use crate::TerminalSize;
use crate::env;
use crate::env::SpawnEnvResolver;
use crate::pty::{PtyCommand, PtyEvent, PtyProcess};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Startup diagnostics retain the failed boundary without logging environment values.
#[derive(Debug, thiserror::Error)]
pub(crate) enum PiLaunchError {
    #[error("无法创建环境运行时：{0}")]
    Environment(std::io::Error),
    #[error("工作目录无效：{0}")]
    Directory(std::io::Error),
    #[error("工作目录不是文件夹")]
    NotDirectory,
    #[error("{0}")]
    Spawn(crate::pty::PtyError),
}

/// Fully resolved launch context. Executable lookup uses this exact environment's PATH.
pub(crate) struct PiLaunchPlan {
    command: PtyCommand,
    size: TerminalSize,
}
impl PiLaunchPlan {
    /// Resolve a launch outside the UI thread. Login-shell failures retain the inherited-environment fallback.
    /// # Errors
    /// Returns a diagnostic if the environment runtime or working directory is unavailable.
    pub(crate) fn prepare(
        directory: &Path,
        size: TerminalSize,
        resolver: &SpawnEnvResolver,
    ) -> Result<Self, PiLaunchError> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(PiLaunchError::Environment)?;
        let environment = runtime.block_on(resolver.resolve());
        let plan = Self::from_environment(
            directory,
            size,
            environment,
            std::env::var_os("LURE_PI_PATH"),
        )?;
        if plan.command.working_directory != directory {
            return Err(PiLaunchError::Spawn(
                crate::pty::PtyError::InvalidWorkingDirectory("工作目录身份已变化".into()),
            ));
        }
        Ok(plan)
    }
    fn from_environment(
        directory: &Path,
        size: TerminalSize,
        environment: env::EnvVars,
        override_path: Option<OsString>,
    ) -> Result<Self, PiLaunchError> {
        let directory = directory.canonicalize().map_err(PiLaunchError::Directory)?;
        if !directory.is_dir() {
            return Err(PiLaunchError::NotDirectory);
        }
        let mut environment = env::prune_host_terminal_marks(environment);
        for (key, value) in [
            ("TERM", "xterm-256color"),
            ("COLORTERM", "truecolor"),
            ("TERM_PROGRAM", "Lure"),
            ("PI_HYPERLINKS", "1"),
        ] {
            set_environment(&mut environment, key, value);
        }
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
            .or_else(|| find_executable_in_path("pi", path, &directory))
            .unwrap_or_else(|| PathBuf::from("pi"));
        let mut command = PtyCommand::new(executable, directory);
        command.environment = Some(environment);
        Ok(Self { command, size })
    }
    pub(crate) fn rpc_command(self, session: Option<&Path>) -> tokio::process::Command {
        let mut command = tokio::process::Command::new(self.command.executable);
        command
            .current_dir(self.command.working_directory)
            .args(["--mode", "rpc"]);
        if let Some(environment) = self.command.environment {
            command.env_clear().envs(environment);
        }
        if let Some(session) = session {
            command.arg("--session").arg(session);
        }
        command
    }
    /// Execute the prepared ordinary interactive command; no RPC arguments are added.
    /// # Errors
    /// Returns the PTY launch diagnostic.
    pub(crate) fn launch(
        self,
    ) -> Result<(PtyProcess, std::sync::mpsc::Receiver<PtyEvent>), PiLaunchError> {
        let expected = self.command.working_directory.clone();
        PtyProcess::spawn_checked(self.command, self.size, Some(&expected))
            .map_err(PiLaunchError::Spawn)
    }
}
fn set_environment(environment: &mut env::EnvVars, key: &str, value: &str) {
    environment.retain(|(name, _)| name != key);
    environment.push((key.into(), value.into()));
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
    use std::fs;

    use super::find_executable_in_path;

    #[cfg(unix)]
    #[test]
    fn finds_an_executable_in_the_supplied_path() {
        use std::os::unix::fs::PermissionsExt;

        let directory =
            std::env::temp_dir().join(format!("lure-pty-path-test-{}", std::process::id()));
        fs::create_dir_all(&directory).expect("创建测试目录");
        let executable = directory.join("pi");
        fs::write(&executable, "#!/bin/sh\n").expect("创建测试可执行文件");
        let mut permissions = fs::metadata(&executable)
            .expect("读取测试文件权限")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&executable, permissions).expect("设置测试文件权限");

        let found = find_executable_in_path("pi", directory.as_os_str(), &directory);
        fs::remove_dir_all(&directory).expect("删除测试目录");

        assert_eq!(found, Some(executable));
    }
    #[cfg(unix)]
    #[test]
    fn launch_policy_uses_final_path_and_override_without_rpc_or_host_capabilities() {
        use super::*;
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        fs::create_dir(&bin).unwrap();
        let executable = bin.join("pi");
        fs::write(&executable, "#!/bin/sh\nprintf policy-ok\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        for (explicit, environment_override, expected) in [
            (None, None, executable.canonicalize().unwrap()),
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
            let mut env: env::EnvVars = [
                ("PATH", "bin"),
                ("PI_PROGRAM_STATUS", "0"),
                ("KITTY_WINDOW_ID", "1"),
                ("PI_HYPERLINKS", "0"),
                ("TERM_PROGRAM", "host"),
            ]
            .map(|(k, v)| (k.into(), v.into()))
            .into();
            if let Some(path) = environment_override {
                env.push(("LURE_PI_PATH".into(), path.into()));
            }
            let plan = PiLaunchPlan::from_environment(
                root.path(),
                TerminalSize::new(40, 2),
                env,
                explicit.map(Into::into),
            )
            .unwrap();
            assert_eq!(plan.command.executable, expected);
            assert!(
                plan.command.args.is_empty(),
                "ordinary interactive mode only"
            );
            let env = plan.command.environment.as_ref().unwrap();
            for key in ["KITTY_WINDOW_ID", "PI_PROGRAM_STATUS"] {
                assert!(!env.iter().any(|(name, _)| name == key));
            }
            for (key, value) in [
                ("TERM", "xterm-256color"),
                ("COLORTERM", "truecolor"),
                ("TERM_PROGRAM", "Lure"),
                ("PI_HYPERLINKS", "1"),
                ("PATH", "bin"),
            ] {
                assert_eq!(env.iter().find(|(name, _)| name == key).unwrap().1, value);
            }
        }
    }

    #[test]
    fn directory_is_checked_again_at_execution() {
        use super::*;
        let root = tempfile::tempdir().unwrap();
        let plan = PiLaunchPlan::from_environment(
            root.path(),
            TerminalSize::new(40, 2),
            vec![],
            Some("unused".into()),
        )
        .unwrap();
        drop(root);
        assert!(matches!(
            plan.launch(),
            Err(PiLaunchError::Spawn(
                crate::pty::PtyError::InvalidWorkingDirectory(_)
            ))
        ));
    }
    #[cfg(unix)]
    #[test]
    fn launched_process_observes_final_path_directory_environment_and_override() {
        use super::PiLaunchPlan;
        use crate::TerminalSize;
        use crate::pty::PtyEvent;
        use std::os::unix::fs::PermissionsExt;
        use std::time::{Duration, Instant};
        let directory = tempfile::tempdir().unwrap();
        std::fs::create_dir(directory.path().join("bin")).unwrap();
        for (name, marker) in [("bin/pi", "from-path"), ("override", "from-override")] {
            let path = directory.path().join(name);
            std::fs::write(&path,format!("#!/bin/sh\nprintf '{marker}|%s|%s|%s|%s|%s|%s|%s\\n' \"$PATH\" \"$LURE_TEST_MARKER\" \"$TERM\" \"$PI_HYPERLINKS\" \"${{PI_PROGRAM_STATUS-unset}}\" \"${{KITTY_WINDOW_ID-unset}}\" \"$#\"\npwd\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        for explicit in [false, true] {
            let environment = vec![
                ("PATH".into(), "bin".into()),
                ("LURE_TEST_MARKER".into(), "synthetic".into()),
                ("PI_PROGRAM_STATUS".into(), "inherited".into()),
                ("KITTY_WINDOW_ID".into(), "inherited".into()),
            ];
            let plan = PiLaunchPlan::from_environment(
                directory.path(),
                TerminalSize::new(80, 24),
                environment,
                explicit.then(|| directory.path().join("override").into_os_string()),
            )
            .unwrap();
            let (mut process, events) = plan.launch().unwrap();
            let deadline = Instant::now() + Duration::from_secs(3);
            let mut output = Vec::new();
            loop {
                match events
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .unwrap()
                {
                    PtyEvent::Output(bytes) => output.extend(bytes),
                    PtyEvent::Exited(status) => {
                        assert!(status.success);
                        break;
                    }
                    PtyEvent::ReadFailed(error) => panic!("{error}"),
                }
            }
            assert!(process.wait_for_exit(Duration::from_secs(3)).unwrap());
            let output = String::from_utf8(output).unwrap();
            let marker = if explicit {
                "from-override"
            } else {
                "from-path"
            };
            assert!(output.contains(&format!(
                "{marker}|bin|synthetic|xterm-256color|1|unset|unset|0"
            )));
            assert!(output.contains(directory.path().canonicalize().unwrap().to_str().unwrap()));
        }
    }
}
