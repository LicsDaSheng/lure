//! OSC 8 超链接的打开策略。
//!
//! 终端内核只负责把超链接元数据带到单元格上；是否允许打开、打开什么目标，
//! 由展示层收敛。任何来自终端输出的 URI 都等价于把外部协议处理器暴露给
//! 该输出，所以这里采用显式白名单，而不是把未知 scheme 原样交给系统。

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// 对话链接的目标类型，决定 URL 白名单与本地路径解析方式。
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkKind {
    Uri,
    Url,
    Path,
}

/// 允许交给系统默认方式打开的最长 URI。
pub const MAX_URI_BYTES: usize = 2047;

/// 一次待打开的链接目标。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpenTarget {
    /// 交给系统默认浏览器或邮件客户端打开的网络地址。
    Url(String),
    /// 交给系统默认应用打开的本地绝对路径。
    File(PathBuf),
}

/// 无法打开时保留原因，用于非阻塞提示；不影响终端内容与 Pi 进程。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpenError {
    /// 空链接或超长链接。
    Empty,
    /// 不在白名单内的 scheme。
    UnsupportedScheme(String),
    /// `file:` 目标不是绝对路径或无法解析。
    InvalidPath(String),
}

impl OpenError {
    #[must_use]
    pub fn message(&self) -> String {
        match self {
            Self::Empty => "链接为空或过长，已忽略".to_string(),
            Self::UnsupportedScheme(scheme) => {
                format!("不打开 {scheme} 链接，仅支持 http、https、mailto 与文件路径")
            }
            Self::InvalidPath(path) => format!("文件链接不是有效的绝对路径：{path}"),
        }
    }
}

/// 按链接来源解析为可打开的目标。
///
/// - [`LinkKind::Uri`]：带 scheme 的 URI 目标按白名单校验；无 scheme
///   的目标先去掉片段和查询、百分号解码，再以 `base` 解析文件路径。
/// - [`LinkKind::Url`]：交给 [`resolve_target`] 按 scheme 校验，不回退为文件。
/// - [`LinkKind::Path`]：字面文件路径，不做 URI 解码；相对路径以 `base`
///   （当前项目目录）为基准解析，绝对路径与 `~/` 直接展开。
///
/// # Errors
///
/// 与 [`resolve_target`] 相同；相对路径在 `base` 为相对目录本身时也会失败。
pub fn resolve_link(kind: LinkKind, target: &str, base: &Path) -> Result<OpenTarget, OpenError> {
    let target = target.trim();
    if target.is_empty() || target.len() > MAX_URI_BYTES {
        return Err(OpenError::Empty);
    }
    if matches!(kind, LinkKind::Url) || (matches!(kind, LinkKind::Uri) && has_uri_scheme(target)) {
        return resolve_target(target);
    }
    let decoded;
    let target = if matches!(kind, LinkKind::Uri) {
        decoded = percent_decode(strip_fragment(target))
            .ok_or_else(|| OpenError::InvalidPath(target.to_string()))?;
        if decoded.is_empty() {
            return Err(OpenError::Empty);
        }
        decoded.as_str()
    } else {
        target
    };
    let expanded = expand_home(target);
    let path = PathBuf::from(&expanded);
    let absolute = if path.is_absolute() {
        path
    } else {
        base.join(path)
    };
    if !absolute.is_absolute() {
        return Err(OpenError::InvalidPath(expanded));
    }
    Ok(OpenTarget::File(clean_path(&absolute)))
}

/// 按 URI 语法识别 scheme；路径中斜杠后的冒号不是协议分隔符。
fn has_uri_scheme(target: &str) -> bool {
    let Some((scheme, _)) = target.split_once(':') else {
        return false;
    };
    let mut bytes = scheme.bytes();
    bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

/// 把 `~/x` 展开为用户主目录；其他形式原样返回。
fn expand_home(target: &str) -> String {
    let Some(rest) = target.strip_prefix("~/") else {
        return target.to_string();
    };
    match std::env::var_os("HOME") {
        Some(home) if !home.is_empty() => {
            Path::new(&home).join(rest).to_string_lossy().into_owned()
        }
        _ => target.to_string(),
    }
}

/// 解析 OSC 8 URI 为可打开的目标。
///
/// 支持 `http`、`https`、`mailto` 与 `file`。`file` 目标会去掉 `#L42` 这类
/// 编辑器行号片段后按绝对路径处理；相对路径没有明确的基准目录可比对，直接拒绝。
///
/// # Errors
///
/// - [`OpenError::Empty`]：链接为空或超过 [`MAX_URI_BYTES`]。
/// - [`OpenError::UnsupportedScheme`]：scheme 不在白名单内，或根本没有 scheme。
/// - [`OpenError::InvalidPath`]：`file:` 目标无法解码或不是绝对路径。
pub fn resolve_target(uri: &str) -> Result<OpenTarget, OpenError> {
    let uri = uri.trim();
    if uri.is_empty() || uri.len() > MAX_URI_BYTES {
        return Err(OpenError::Empty);
    }
    let Some((scheme, rest)) = uri.split_once(':') else {
        return Err(OpenError::UnsupportedScheme(uri.to_string()));
    };
    let scheme = scheme.to_ascii_lowercase();
    match scheme.as_str() {
        "http" | "https" | "mailto" => Ok(OpenTarget::Url(uri.to_string())),
        "file" => parse_file_uri(rest).map(OpenTarget::File),
        _ => Err(OpenError::UnsupportedScheme(scheme)),
    }
}

/// 解析 `file:` 之后的部分，兼容 `file:///path`、`file://host/path` 与省略斜杠的写法。
fn parse_file_uri(rest: &str) -> Result<PathBuf, OpenError> {
    let trimmed = rest.trim_start_matches("//");
    // 保留 UNC 风格主机名之外的绝对路径；空主机（file:///path）直接得到 /path。
    let trimmed = match trimmed.strip_prefix('/') {
        Some(rest) => format!("/{}", strip_fragment(rest)),
        None => strip_fragment(trimmed).to_string(),
    };
    let decoded =
        percent_decode(&trimmed).ok_or_else(|| OpenError::InvalidPath(trimmed.clone()))?;
    let decoded = expand_home(&decoded);
    let path = PathBuf::from(&decoded);
    if !path.is_absolute() {
        return Err(OpenError::InvalidPath(decoded));
    }
    Ok(clean_path(&path))
}

/// 去掉 `#L42`、`?query` 等不属于文件系统的后缀。
fn strip_fragment(path: &str) -> &str {
    let end = path.find(['#', '?']).unwrap_or(path.len());
    &path[..end]
}

/// 折叠 `.` 与 `..`；不访问文件系统，缺失的路径仍然允许交给系统打开。
fn clean_path(path: &Path) -> PathBuf {
    let mut cleaned = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                cleaned.pop();
            }
            std::path::Component::CurDir => {}
            component => cleaned.push(component.as_os_str()),
        }
    }
    cleaned
}

/// 百分号解码；非法转义（如 `%zz`、`%4`）返回 `None`。
fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'%' {
            decoded.push(bytes[index]);
            index += 1;
            continue;
        }
        let high = hex_value(*bytes.get(index + 1)?)?;
        let low = hex_value(*bytes.get(index + 2)?)?;
        decoded.push((high << 4) | low);
        index += 3;
    }
    String::from_utf8(decoded).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

impl OpenTarget {
    /// 返回系统打开器使用的目标；文件使用原生路径，不转换为 URL。
    ///
    /// # Errors
    ///
    /// 本地文件缺失或无法访问时返回可呈现给用户的错误。
    pub fn system_target(&self) -> Result<&OsStr, String> {
        match self {
            Self::Url(url) => Ok(OsStr::new(url)),
            Self::File(path) => {
                std::fs::metadata(path).map_err(|error| {
                    if error.kind() == std::io::ErrorKind::NotFound {
                        format!("文件不存在或已移动：{}。请检查链接目标。", path.display())
                    } else {
                        format!("无法访问文件：{}：{error}", path.display())
                    }
                })?;
                Ok(path.as_os_str())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_and_mail_links_are_passed_through() {
        for uri in [
            "https://example.dev/a?b=1#c",
            "http://x.dev",
            "mailto:a@b.dev",
        ] {
            assert_eq!(
                resolve_target(uri),
                Ok(OpenTarget::Url(uri.to_string())),
                "{uri}"
            );
        }
    }

    #[test]
    fn unknown_schemes_are_rejected_instead_of_delegating_to_the_system() {
        assert_eq!(
            resolve_target("javascript:alert(1)"),
            Err(OpenError::UnsupportedScheme("javascript".to_string()))
        );
        assert_eq!(
            resolve_target("vscode://file/etc/hosts"),
            Err(OpenError::UnsupportedScheme("vscode".to_string()))
        );
        assert_eq!(
            resolve_target("relative/path"),
            Err(OpenError::UnsupportedScheme("relative/path".to_string()))
        );
    }

    #[test]
    fn file_links_decode_percent_escapes_and_drop_editor_fragments() {
        assert_eq!(
            resolve_target("file:///tmp/a%20b.txt#L42"),
            Ok(OpenTarget::File(PathBuf::from("/tmp/a b.txt")))
        );
        assert_eq!(
            resolve_target("file:///Users/x/%E6%97%A5%E5%BF%97.md"),
            Ok(OpenTarget::File(PathBuf::from("/Users/x/日志.md")))
        );
        assert_eq!(
            resolve_target("file:///tmp/../etc/hosts"),
            Ok(OpenTarget::File(PathBuf::from("/etc/hosts")))
        );
    }

    #[test]
    fn malformed_or_relative_file_links_are_rejected() {
        assert_eq!(
            resolve_target("file:///tmp/%zz"),
            Err(OpenError::InvalidPath("/tmp/%zz".to_string()))
        );
        assert_eq!(
            resolve_target("file:relative.md"),
            Err(OpenError::InvalidPath("relative.md".to_string()))
        );
    }

    #[test]
    fn empty_and_oversized_links_are_rejected() {
        assert_eq!(resolve_target("   "), Err(OpenError::Empty));
        let long = format!("https://x.dev/{}", "a".repeat(MAX_URI_BYTES));
        assert_eq!(resolve_target(&long), Err(OpenError::Empty));
    }

    #[test]
    fn relative_paths_resolve_against_the_project_directory() {
        let base = Path::new("/Users/me/project");
        assert_eq!(
            resolve_link(LinkKind::Path, "crates/a.rs", base),
            Ok(OpenTarget::File(PathBuf::from(
                "/Users/me/project/crates/a.rs"
            )))
        );
        assert_eq!(
            resolve_link(LinkKind::Path, "/tmp/a.rs", base),
            Ok(OpenTarget::File(PathBuf::from("/tmp/a.rs")))
        );
        assert_eq!(
            resolve_link(LinkKind::Path, "../other/a.rs", base),
            Ok(OpenTarget::File(PathBuf::from("/Users/me/other/a.rs")))
        );
    }

    #[test]
    fn osc8_paths_resolve_against_the_project_directory() {
        let base = Path::new("/Users/me/project");
        for (target, expected) in [
            (
                "OPC/knowledge/AI与Agent/mcpfs-MCP与文件系统能力接口.md",
                "/Users/me/project/OPC/knowledge/AI与Agent/mcpfs-MCP与文件系统能力接口.md",
            ),
            ("../notes/a.md", "/Users/me/notes/a.md"),
            ("/tmp/a.md", "/tmp/a.md"),
            ("docs/a%20b.md#L42", "/Users/me/project/docs/a b.md"),
            (
                "docs/%E6%97%A5%E5%BF%97.md?view=1",
                "/Users/me/project/docs/日志.md",
            ),
            ("docs/a%23b%3Fc%25.md", "/Users/me/project/docs/a#b?c%.md"),
            ("docs/a:b.md", "/Users/me/project/docs/a:b.md"),
        ] {
            assert_eq!(
                resolve_link(LinkKind::Uri, target, base),
                Ok(OpenTarget::File(PathBuf::from(expected))),
                "{target}"
            );
        }
    }

    #[test]
    fn osc8_path_validation_does_not_weaken_scheme_checks() {
        let base = Path::new("/tmp/project");
        for target in [
            "javascript:alert(1)",
            "vscode://file/etc/hosts",
            "custom:a.md",
        ] {
            assert!(matches!(
                resolve_link(LinkKind::Uri, target, base),
                Err(OpenError::UnsupportedScheme(_))
            ));
        }
        for target in ["docs/%zz.md", "docs/%4", "docs/%FF.md"] {
            assert!(matches!(
                resolve_link(LinkKind::Uri, target, base),
                Err(OpenError::InvalidPath(_))
            ));
        }
        assert_eq!(
            resolve_link(LinkKind::Uri, " ", base),
            Err(OpenError::Empty)
        );
        assert_eq!(
            resolve_link(LinkKind::Uri, &"a".repeat(MAX_URI_BYTES + 1), base),
            Err(OpenError::Empty)
        );
        assert!(matches!(
            resolve_link(LinkKind::Uri, "docs/a.md", Path::new("relative")),
            Err(OpenError::InvalidPath(_))
        ));
        assert!(matches!(
            resolve_link(LinkKind::Url, "docs/a.md", base),
            Err(OpenError::UnsupportedScheme(_))
        ));
    }

    #[test]
    fn literal_paths_preserve_percent_signs_and_fragments() {
        assert_eq!(
            resolve_link(LinkKind::Path, "docs/100%#?.md", Path::new("/tmp")),
            Ok(OpenTarget::File(PathBuf::from("/tmp/docs/100%#?.md")))
        );
    }

    #[test]
    fn url_and_uri_link_kinds_keep_the_scheme_whitelist() {
        let base = Path::new("/tmp");
        assert_eq!(
            resolve_link(LinkKind::Url, "https://example.dev", base),
            Ok(OpenTarget::Url("https://example.dev".to_string()))
        );
        assert_eq!(
            resolve_link(LinkKind::Uri, "file:///tmp/a.rs", base),
            Ok(OpenTarget::File(PathBuf::from("/tmp/a.rs")))
        );
        assert!(matches!(
            resolve_link(LinkKind::Uri, "javascript:alert(1)", base),
            Err(OpenError::UnsupportedScheme(_))
        ));
    }

    #[test]
    fn system_target_preserves_native_file_names() {
        let directory = tempfile::tempdir().expect("创建测试目录");
        let path = directory.path().join("mcpfs与Agent Runtime设计%选择.md");
        std::fs::write(&path, "test").expect("创建测试文件");
        let target = OpenTarget::File(path.clone());
        assert_eq!(target.system_target(), Ok(path.as_os_str()));
        let url = OpenTarget::Url("https://example.dev/a%20b".to_string());
        assert_eq!(
            url.system_target(),
            Ok(std::ffi::OsStr::new("https://example.dev/a%20b"))
        );
    }

    #[test]
    fn missing_file_is_reported_before_launching_the_system_app() {
        let directory = tempfile::tempdir().expect("创建测试目录");
        let path = directory.path().join("已移动.md");
        let target = OpenTarget::File(path.clone());
        let error = target
            .system_target()
            .expect_err("缺失文件不应启动系统应用");
        assert!(error.contains("文件不存在或已移动"), "{error}");
        assert!(error.contains(path.to_string_lossy().as_ref()), "{error}");
    }
}
