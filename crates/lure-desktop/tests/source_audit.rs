use std::fs;
use std::path::Path;

#[test]
fn workspace_is_pure_rust_and_contains_no_tauri_or_web_frontend_entrypoints() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let manifest = fs::read_to_string(root.join("Cargo.toml")).unwrap();
    assert!(!manifest.to_ascii_lowercase().contains("tauri"));
    assert!(manifest.contains("rio-vt"));
    assert!(
        !manifest.contains("alacritty_terminal"),
        "终端内核必须完成到 rio-vt 的迁移"
    );
    assert!(!manifest.contains("vt100"));
    assert!(!root.join("src-tauri").exists());
    assert!(!root.join("package.json").exists());
    assert!(!root.join("src/main.tsx").exists());
}

#[test]
fn macos_bundle_uses_the_lure_logo_and_native_application_identity() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let script = fs::read_to_string(root.join("scripts/package-macos.sh")).unwrap();
    let plist = fs::read_to_string(root.join("packaging/macos/Info.plist")).unwrap();
    assert!(script.contains("assets/logo.svg"));
    assert!(root.join("assets/logo.svg").exists());
    assert!(script.contains("iconutil"));
    assert!(script.contains("lure-desktop"));
    assert!(plist.contains("com.lure.desktop"));
    assert!(plist.contains("Lure.icns"));
    assert!(plist.contains("NSHighResolutionCapable"));
}

#[test]
fn project_documentation_describes_local_pi_projects() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let main = fs::read_to_string(root.join("crates/lure-desktop/src/desktop/app.rs")).unwrap();
    assert!(!main.contains("current_order"));
    assert!(!main.contains("session.order"));
    let overview = fs::read_to_string(root.join("docs/overview.md")).unwrap();
    assert!(overview.contains("rio-vt"));
    assert!(overview.contains("projects.yaml"));
    assert!(!overview.contains("创建 `~/lure`"));
    let readme = fs::read_to_string(root.join("README.md")).unwrap();
    assert!(readme.contains("rio-vt"));
    assert!(readme.contains("projects.yaml"));
    assert!(!readme.contains("`~/lure`"));
}

#[test]
fn gpui_ce_is_pinned_to_the_requested_upstream_repository() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let manifest = fs::read_to_string(root.join("Cargo.toml")).unwrap();
    assert!(manifest.contains("https://github.com/gpui-ce/gpui-ce"));
    assert!(manifest.contains("rev ="));
}

#[test]
fn terminal_protocol_layer_has_no_desktop_or_pi_dependencies() {
    let terminal = include_str!("../src/terminal.rs");
    for forbidden in [
        "gpui::",
        "RenderImage",
        "crate::theme",
        "pi_runtime",
        "serde_yaml",
        "SessionRuntime",
    ] {
        assert!(
            !terminal.contains(forbidden),
            "protocol layer depends on {forbidden}"
        );
    }
    let links = include_str!("../src/links.rs");
    for forbidden in [
        "ToolCall",
        "AssistantMessage",
        "tool_name",
        "session_id",
        "is_streaming",
        "reasoning_text",
    ] {
        assert!(!links.contains(forbidden));
    }
}

#[test]
fn generic_pty_has_no_pi_launch_policy() {
    let pty = include_str!("../../lure-pi-runtime/src/pty/mod.rs");
    for forbidden in [
        "LURE_PI_PATH",
        "PI_HYPERLINKS",
        "SpawnEnvResolver",
        "resolve_pi",
        "scutil",
        "--mode",
    ] {
        assert!(!pty.contains(forbidden));
    }
}

#[test]
fn runtime_dependency_closure_is_gui_free_and_pty_is_private() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let output = std::process::Command::new(env!("CARGO"))
        .args([
            "tree",
            "--locked",
            "--offline",
            "-p",
            "lure-pi-runtime",
            "--edges",
            "normal,build",
            "--prefix",
            "none",
        ])
        .current_dir(&root)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let tree = String::from_utf8(output.stdout).unwrap();
    for forbidden in ["gpui", "rio-vt", "rio-graphics", "image v", "lure-desktop"] {
        assert!(!tree.contains(forbidden), "{tree}");
    }
    let lib = include_str!("../../lure-pi-runtime/src/lib.rs")
        .lines()
        .filter(|line| !line.trim_start().starts_with("//!"))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(lib.contains("mod pty;"));
    assert!(!lib.contains("pub mod pty"));
    for forbidden in [
        "PtyProcess",
        "PtyCommand",
        "PiLaunchPlan",
        "SpawnEnvResolver",
    ] {
        assert!(!lib.contains(forbidden));
    }
    assert!(!root.join("crates/lure-pty").exists());
    assert!(!root.join("crates/lure-desktop/src/pi_runtime").exists());
    assert!(
        !root
            .join("crates/lure-desktop/src/application/sessions/runtime.rs")
            .exists()
    );
}
