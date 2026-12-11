//! Pi 子进程环境合成。
//!
//! GUI 方式启动的 Lure 不加载用户 shell 启动文件。本模块捕获登录 shell 环境
//! 以保留 API key，按显式开关注入或移除代理变量，并覆盖运行时 PATH。

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::sync::OnceCell;

/// 捕获输出中隔离 shell rc 噪音的哨兵行。
const ENV_SENTINEL: &str = "__LURE_ENV_7F3A9C_BEGIN__";

/// 登录 shell 环境捕获的超时上限。
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(5);

/// 环境变量条目。
pub(crate) type EnvVars = Vec<(OsString, OsString)>;

/// 环境合成器：登录 shell 环境捕获一次并缓存，代理由应用开关控制。
#[derive(Debug, Default)]
pub(crate) struct SpawnEnvResolver {
    shell_env: OnceCell<Option<EnvVars>>,
    proxy_enabled: AtomicBool,
}

impl SpawnEnvResolver {
    #[must_use]
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn set_proxy_enabled(&self, enabled: bool) {
        self.proxy_enabled.store(enabled, Ordering::Release);
    }

    /// 合成一份完整的 Pi 子进程环境。
    ///
    /// shell 环境捕获失败时回退为继承当前进程环境，不劣于既有行为。
    pub(crate) async fn resolve(&self) -> EnvVars {
        let captured = self
            .shell_env
            .get_or_init(|| async { capture_login_shell_env(CAPTURE_TIMEOUT).await })
            .await
            .clone();
        apply_proxy_mode(
            resolve_environment(captured, || std::env::vars_os().collect()),
            self.proxy_enabled.load(Ordering::Acquire),
        )
    }
}

fn resolve_environment(captured: Option<EnvVars>, inherited: impl FnOnce() -> EnvVars) -> EnvVars {
    let base = captured.unwrap_or_else(inherited);
    let home = lookup(&base, "HOME");
    let path = lookup(&base, "PATH");
    let runtime_path = pi_runtime_path(home.as_deref(), path.as_deref());
    build_spawn_env(base, runtime_path)
}

fn lookup(vars: &EnvVars, key: &str) -> Option<OsString> {
    vars.iter()
        .find(|(name, _)| name == OsStr::new(key))
        .map(|(_, value)| value.clone())
}

/// 捕获用户登录 shell 的完整环境。
///
/// 通过 `$SHELL -lic` 执行「哨兵行 + `env -0`」，以 NUL 分隔解析，
/// 隔离 rc 文件向 stdout 输出的噪音。失败（无 shell、超时、输出异常）
/// 返回 `None`，由调用方回退为继承环境。
pub(crate) async fn capture_login_shell_env(timeout: Duration) -> Option<EnvVars> {
    capture_login_shell_env_with(
        std::env::var_os("SHELL").map(std::path::PathBuf::from),
        &[],
        timeout,
    )
    .await
}

async fn capture_login_shell_env_with(
    shell: Option<std::path::PathBuf>,
    extra_env: &[(OsString, OsString)],
    timeout: Duration,
) -> Option<EnvVars> {
    let shell = shell?;
    let script = format!("printf '%s\\n' {ENV_SENTINEL}; command env -0");
    let mut command = tokio::process::Command::new(shell);
    command
        .args(["-l", "-i", "-c", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    for (name, value) in extra_env {
        command.env(name, value);
    }
    let output = capture_output(command, timeout).await?;
    parse_captured_env(&output)
}

// Keep the child outside the timed future so timeout explicitly kills AND reaps it.
// No detached pipe reader or Tokio reaper is left behind when the per-launch runtime ends.
async fn capture_output(
    mut command: tokio::process::Command,
    timeout: Duration,
) -> Option<Vec<u8>> {
    command
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = command.spawn().ok()?;
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        return None;
    };
    let mut bytes = Vec::new();
    let capture = async { tokio::try_join!(child.wait(), stdout.read_to_end(&mut bytes)) };
    match tokio::time::timeout(timeout, capture).await {
        Ok(Ok((status, _))) if status.success() => Some(bytes),
        _ => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            None
        }
    }
}

/// 解析 shell 捕获输出：哨兵行之后为 `env -0` 的 NUL 分隔条目。
fn parse_captured_env(output: &[u8]) -> Option<EnvVars> {
    let marker = format!("{ENV_SENTINEL}\n");
    let start = find_subsequence(output, marker.as_bytes())? + marker.len();
    let entries: Vec<(OsString, OsString)> = output[start..]
        .split(|byte| *byte == 0)
        .filter(|entry| !entry.is_empty())
        .filter_map(|entry| {
            let eq = entry.iter().position(|byte| *byte == b'=')?;
            Some((os_string(&entry[..eq]), os_string(&entry[eq + 1..])))
        })
        .collect();
    if entries.is_empty() {
        None
    } else {
        Some(entries)
    }
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

#[cfg(unix)]
fn os_string(bytes: &[u8]) -> OsString {
    use std::os::unix::ffi::OsStringExt;
    OsString::from_vec(bytes.to_vec())
}

#[cfg(not(unix))]
fn os_string(bytes: &[u8]) -> OsString {
    OsString::from(String::from_utf8_lossy(bytes).into_owned())
}

/// 代理环境变量同族键（大小写）。
const PROXY_KEYS: [&str; 8] = [
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
];

/// 关闭时清除 shell / 宿主代理；开启时强制使用应用代理，不继承旧代理和绕过规则。
fn apply_proxy_mode(environment: EnvVars, enabled: bool) -> EnvVars {
    let mut environment: EnvVars = environment
        .into_iter()
        .filter(|(key, _)| {
            !PROXY_KEYS
                .iter()
                .any(|candidate| key == OsStr::new(candidate))
        })
        .collect();
    if enabled {
        for key in [
            "HTTP_PROXY",
            "http_proxy",
            "HTTPS_PROXY",
            "https_proxy",
            "ALL_PROXY",
            "all_proxy",
        ] {
            environment.push((key.into(), "http://127.0.0.1:7890".into()));
        }
    }
    environment
}

/// 宿主终端泄露给 Pi 的能力探测标记与协议覆盖项。
///
/// 从 iTerm2、Ghostty、kitty 等终端内启动 Lure 时，这些变量会经由当前进程
/// 继承到 PTY 子进程，令 Pi 误判外层终端能力，或绕过 Lure 的协议协商。
const HOST_TERMINAL_KEYS: [&str; 11] = [
    "ITERM_SESSION_ID",
    "KITTY_WINDOW_ID",
    "GHOSTTY_RESOURCES_DIR",
    "WEZTERM_PANE",
    "WT_SESSION",
    "ALACRITTY_WINDOW_ID",
    "TERMINAL_EMULATOR",
    "WARP_SESSION_ID",
    "ORCA_IMAGE_PROTOCOL",
    "PI_IMAGE_PROTOCOL",
    "PI_PROGRAM_STATUS",
];

/// 清理宿主终端泄露的能力探测标记，只保留 Lure 自身的终端身份。
#[must_use]
pub(crate) fn prune_host_terminal_marks(environment: EnvVars) -> EnvVars {
    environment
        .into_iter()
        .filter(|(name, _)| !HOST_TERMINAL_KEYS.iter().any(|key| name == OsStr::new(key)))
        .collect()
}

/// 合并合成环境：保留登录 shell 环境并覆盖运行时 PATH。
#[must_use]
pub(crate) fn build_spawn_env(base: EnvVars, runtime_path: OsString) -> EnvVars {
    let mut merged: BTreeMap<OsString, OsString> = base.into_iter().collect();
    merged.insert(OsString::from("PATH"), runtime_path);
    merged.into_iter().collect()
}

/// 计算 Pi 子进程的运行时 PATH：继承 PATH + 常见用户级安装目录。
#[must_use]
pub(crate) fn pi_runtime_path(home: Option<&OsStr>, inherited_path: Option<&OsStr>) -> OsString {
    let mut directories: Vec<std::path::PathBuf> = inherited_path
        .map(std::env::split_paths)
        .into_iter()
        .flatten()
        .collect();

    if let Some(home) = home {
        let home = Path::new(home);
        directories.extend([
            home.join(".local/bin"),
            home.join(".hermes/node/bin"),
            home.join(".volta/bin"),
            home.join(".bun/bin"),
        ]);
    }
    directories.extend([
        std::path::PathBuf::from("/opt/homebrew/bin"),
        std::path::PathBuf::from("/usr/local/bin"),
    ]);
    directories.dedup();

    std::env::join_paths(directories)
        .unwrap_or_else(|_| inherited_path.map_or_else(OsString::new, OsString::from))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试用临时目录：避免新增 tempfile 依赖，进程号 + 计数保证唯一。
    struct TestDir(std::path::PathBuf);

    impl TestDir {
        fn new() -> Self {
            use std::sync::atomic::{AtomicU32, Ordering};
            static COUNTER: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!(
                "lure-env-test-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn captured(entries: &[(&str, &str)], junk_before: &str) -> Vec<u8> {
        let mut output = junk_before.as_bytes().to_vec();
        output.extend_from_slice(format!("{ENV_SENTINEL}\n").as_bytes());
        for (index, (key, value)) in entries.iter().enumerate() {
            if index > 0 {
                output.push(0);
            }
            output.extend_from_slice(format!("{key}={value}").as_bytes());
        }
        output
    }

    // ---- parse_captured_env ----

    #[test]
    fn parse_captured_env_skips_rc_junk_before_sentinel() {
        let output = captured(
            &[("HOME", "/Users/demo"), ("LURE_MARKER", "hello")],
            "p10k-instant-prompt-output\n一些中文噪音\n",
        );
        let vars = parse_captured_env(&output).expect("应解析成功");
        assert!(vars.contains(&(OsString::from("HOME"), OsString::from("/Users/demo"))));
        assert!(vars.contains(&(OsString::from("LURE_MARKER"), OsString::from("hello"))));
        assert_eq!(vars.len(), 2);
    }

    #[test]
    fn parse_captured_env_returns_none_without_sentinel() {
        assert!(parse_captured_env(b"PATH=/usr/bin\0HOME=/root").is_none());
    }

    #[test]
    fn parse_captured_env_returns_none_when_no_entries() {
        let output = format!("噪音\n{ENV_SENTINEL}\n");
        assert!(parse_captured_env(output.as_bytes()).is_none());
    }

    #[test]
    fn parse_captured_env_preserves_newlines_and_equals_in_values() {
        let mut output = format!("{ENV_SENTINEL}\n").into_bytes();
        output.extend_from_slice(b"MULTI=line1\nline2=still-value");
        let vars = parse_captured_env(&output).expect("应解析成功");
        assert_eq!(
            vars,
            vec![(
                OsString::from("MULTI"),
                OsString::from("line1\nline2=still-value")
            )]
        );
    }

    #[test]
    fn parse_captured_env_skips_entries_without_equals() {
        let mut output = format!("{ENV_SENTINEL}\n").into_bytes();
        output.extend_from_slice(b"BROKEN\0OK=1");
        let vars = parse_captured_env(&output).expect("应解析成功");
        assert_eq!(vars, vec![(OsString::from("OK"), OsString::from("1"))]);
    }

    // ---- capture_login_shell_env ----

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn capture_reads_login_shell_env_and_ignores_rc_noise() {
        let temp = TestDir::new();
        std::fs::write(
            temp.0.join(".zshrc"),
            "echo rc-stdout-noise\nexport LURE_CAPTURE_MARKER=from-rc\n",
        )
        .unwrap();
        let vars = capture_login_shell_env_with(
            Some(std::path::PathBuf::from("/bin/zsh")),
            &[
                (OsString::from("ZDOTDIR"), temp.0.as_os_str().to_os_string()),
                (OsString::from("HOME"), temp.0.as_os_str().to_os_string()),
            ],
            Duration::from_secs(10),
        )
        .await
        .expect("应捕获到 shell 环境");
        assert!(vars.contains(&(
            OsString::from("LURE_CAPTURE_MARKER"),
            OsString::from("from-rc")
        )));
        assert!(!vars.iter().any(|(key, _)| key == "rc-stdout-noise"));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn capture_returns_none_on_timeout() {
        let temp = TestDir::new();
        std::fs::write(temp.0.join(".zshrc"), "while true; do :; done\n").unwrap();
        let vars = capture_login_shell_env_with(
            Some(std::path::PathBuf::from("/bin/zsh")),
            &[
                (OsString::from("ZDOTDIR"), temp.0.as_os_str().to_os_string()),
                (OsString::from("HOME"), temp.0.as_os_str().to_os_string()),
            ],
            Duration::from_millis(300),
        )
        .await;
        assert!(vars.is_none());
    }

    #[test]
    fn proxy_switch_defaults_off_and_overrides_shell_values() {
        let base = vars(&[
            ("HTTP_PROXY", "http://old:1"),
            ("https_proxy", "http://old:2"),
            ("NO_PROXY", "localhost"),
        ]);
        let off = apply_proxy_mode(base.clone(), false);
        assert!(off.iter().all(|(key, _)| {
            !PROXY_KEYS
                .iter()
                .any(|candidate| key == OsStr::new(candidate))
        }));
        let on = apply_proxy_mode(base, true);
        for key in [
            "HTTP_PROXY",
            "http_proxy",
            "HTTPS_PROXY",
            "https_proxy",
            "ALL_PROXY",
            "all_proxy",
        ] {
            assert_eq!(
                lookup(&on, key),
                Some(OsString::from("http://127.0.0.1:7890"))
            );
        }
        assert!(lookup(&on, "NO_PROXY").is_none());
    }

    // ---- build_spawn_env ----

    fn vars(pairs: &[(&str, &str)]) -> EnvVars {
        pairs
            .iter()
            .map(|(key, value)| (OsString::from(key), OsString::from(value)))
            .collect()
    }

    #[test]
    fn prune_host_terminal_marks_drops_inherited_capability_probes() {
        let environment = vars(&[
            ("HOME", "/Users/me"),
            ("ITERM_SESSION_ID", "w0t0p0"),
            ("KITTY_WINDOW_ID", "2"),
            ("GHOSTTY_RESOURCES_DIR", "/Applications/Ghostty.app"),
            ("PI_IMAGE_PROTOCOL", "iterm2"),
            ("PATH", "/usr/bin"),
        ]);
        let pruned = prune_host_terminal_marks(environment);
        let keys: Vec<&str> = pruned
            .iter()
            .map(|(name, _)| name.to_str().unwrap_or_default())
            .collect();
        assert_eq!(keys, ["HOME", "PATH"], "宿主终端标记必须被清除");
    }

    #[test]
    fn prune_host_terminal_marks_drops_program_status_for_every_value() {
        for value in ["0", "1", "enabled"] {
            let pruned = prune_host_terminal_marks(vars(&[
                ("HOME", "/Users/me"),
                ("PI_PROGRAM_STATUS", value),
                ("PATH", "/usr/bin"),
            ]));
            assert_eq!(
                pruned,
                vars(&[("HOME", "/Users/me"), ("PATH", "/usr/bin")]),
                "PI_PROGRAM_STATUS={value} 必须被清除"
            );
        }
    }

    #[test]
    fn build_spawn_env_forces_runtime_path() {
        let base = vars(&[("PATH", "/original/bin")]);
        let merged = build_spawn_env(base, OsString::from("/runtime/bin"));
        assert!(merged.contains(&(OsString::from("PATH"), OsString::from("/runtime/bin"))));
        assert!(!merged.contains(&(OsString::from("PATH"), OsString::from("/original/bin"))));
    }

    // ---- SpawnEnvResolver 冒烟 ----

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn resolve_returns_env_with_runtime_path() {
        let resolver = SpawnEnvResolver::new();
        let env = resolver.resolve().await;
        let path = env
            .iter()
            .find(|(key, _)| key == "PATH")
            .map(|(_, value)| value.clone())
            .expect("合成环境必须有 PATH");
        let path = path.to_string_lossy();
        assert!(path.contains("/opt/homebrew/bin") || path.contains("/usr/local/bin"));
    }
    #[cfg(unix)]
    fn assert_query_reaped(path: &Path) {
        let pid = std::fs::read_to_string(path).expect("query must have started before timeout");
        let pid: u32 = pid.trim().parse().unwrap();
        let status = std::process::Command::new("/bin/kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(
            !status.success(),
            "timed-out query PID {pid} still exists (including zombies)"
        );
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn login_timeout_reaps_query_and_uses_inherited_environment_fallback() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(
            directory.path().join(".zshrc"),
            "printf '%s' $$ > \"$ZDOTDIR/query.pid\"; while true; do :; done\n",
        )
        .unwrap();
        let captured = capture_login_shell_env_with(
            Some("/bin/zsh".into()),
            &[
                ("ZDOTDIR".into(), directory.path().as_os_str().into()),
                ("HOME".into(), directory.path().as_os_str().into()),
            ],
            Duration::from_millis(500),
        )
        .await;
        assert!(captured.is_none());
        assert_query_reaped(&directory.path().join("query.pid"));
        let inherited = vars(&[
            ("PATH", "/inherited/bin"),
            ("LURE_TEST_MARKER", "fallback"),
            ("https_proxy", "http://inherited:9"),
        ]);
        let resolved = resolve_environment(captured, || inherited);
        assert_eq!(
            lookup(&resolved, "LURE_TEST_MARKER"),
            Some("fallback".into())
        );
        assert_eq!(
            lookup(&resolved, "https_proxy"),
            Some("http://inherited:9".into())
        );
        assert!(
            std::env::split_paths(&lookup(&resolved, "PATH").unwrap())
                .any(|path| path == Path::new("/inherited/bin"))
        );
    }
}

#[cfg(test)]
mod session_path_tests {
    use super::*;

    #[test]
    fn session_storage_uses_agent_override_and_project_encoding() {
        let vars = vec![("HOME".into(), "/home/test".into())];
        assert_eq!(
            session_storage(&vars, Path::new("/work/a:b")).unwrap(),
            Path::new("/home/test/.pi/agent/sessions/--work-a-b--")
        );
        let vars = vec![("PI_CODING_AGENT_DIR".into(), "/custom".into())];
        assert_eq!(
            session_storage(&vars, Path::new("/work/demo")).unwrap(),
            Path::new("/custom/sessions/--work-demo--")
        );
        assert!(session_storage(&vec![], Path::new("/work/demo")).is_err());
    }
}

/// 按 Pi 默认存储约定解析项目会话目录，不创建目录。
pub(crate) fn session_storage(
    vars: &EnvVars,
    project: &Path,
) -> Result<std::path::PathBuf, String> {
    let home = lookup(vars, "HOME").map(std::path::PathBuf::from);
    let expand = |value: &OsStr| {
        let path = std::path::PathBuf::from(value);
        if let Ok(relative) = path.strip_prefix("~") {
            Ok::<_, String>(home.as_ref().ok_or("无法解析 HOME")?.join(relative))
        } else if path.is_absolute() {
            Ok(path)
        } else {
            Ok(project.join(path))
        }
    };
    let agent = match lookup(vars, "PI_CODING_AGENT_DIR").filter(|value| !value.is_empty()) {
        Some(value) => expand(value.as_os_str())?,
        None => home.as_ref().ok_or("无法解析 HOME")?.join(".pi/agent"),
    };
    if let Some(value) =
        lookup(vars, "PI_CODING_AGENT_SESSION_DIR").filter(|value| !value.is_empty())
    {
        return expand(value.as_os_str());
    }
    if session_dir_setting(&project.join(".pi/settings.json"))?.is_some() {
        return Err("项目配置声明自定义会话目录，无法确认 Pi 的项目授权范围".into());
    }
    if let Some(value) = session_dir_setting(&agent.join("settings.json"))? {
        return expand(OsStr::new(&value));
    }
    let encoded = project
        .to_string_lossy()
        .trim_start_matches(['/', '\\'])
        .replace(['/', '\\', ':'], "-");
    Ok(agent.join("sessions").join(format!("--{encoded}--")))
}

fn session_dir_setting(path: &Path) -> Result<Option<String>, String> {
    use std::io::Read as _;
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法确认会话存储范围：{error}")),
    };
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > 1024 * 1024 {
        return Err("Pi 设置文件超限，无法确认会话存储范围".into());
    }
    let value: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|_| "无法解析 Pi 设置，无法确认会话存储范围".to_owned())?;
    match value.get("sessionDir") {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::String(path)) if !path.is_empty() => Ok(Some(path.clone())),
        _ => Err("Pi 会话目录设置无效".into()),
    }
}
