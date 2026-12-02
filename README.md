# Lure

基于 Tauri 2、React、xterm.js 与 Rust PTY 的 Pi 桌面终端。界面使用 shadcn 风格组件和 Tailwind CSS，项目默认进入终端（Pi 原生 TUI），也可在顶部切换到 RPC 对话，不从终端画面解析聊天内容。

## 前置条件

- 按 Pi 官方方式安装并完成认证，确保 `pi --version` 可执行。
- 安装 Rust（版本由 `rust-toolchain.toml` 固定）、Node.js 22+ 和 pnpm 10。
- 安装 [Tauri 平台开发依赖](https://v2.tauri.app/start/prerequisites/)，macOS 需要 Xcode 命令行工具。

## 开发与打包

```sh
pnpm install
make dev             # Tauri 原生窗口 + Vite 开发服务
make build           # 构建并打包应用
pnpm build:web       # 仅检查并构建前端
```

macOS 打包也可运行 `scripts/package-macos.sh`，产物位于 `target/release/bundle/`。Web 资源随应用打包，生产版不依赖开发服务器。`pnpm dev:web` 只用于前端开发，不提供原生 Pi 运行能力。

### Windows 打包

在 Windows x64 上安装 Visual Studio 2022 Build Tools（勾选“使用 C++ 的桌面开发”和 Windows SDK）、Rust MSVC 工具链、Node.js 22+ 与 pnpm 10。构建 MSI 还需启用 Windows 的“.NET Framework 3.5”可选功能（WiX 工具所需）（见 [Tauri 前置条件](https://v2.tauri.app/start/prerequisites/)）。

在项目根目录的 PowerShell 中执行，无需安装 make：

```powershell
pnpm install --frozen-lockfile
pnpm build:windows
```

Windows 上直接运行 `pnpm build` 也会自动加载平台配置，生成两种安装包：

- `target/release/bundle/nsis/*.exe`
- `target/release/bundle/msi/*.msi`

安装包不包含 Pi；使用者仍需自行安装并认证 Pi。缺少 WebView2 时，安装程序会联网下载运行时。当前安装包未配置代码签名，Windows 可能显示安全提示。

GitHub Actions 的 **Windows 打包** 工作流支持手动触发、`v*` 标签触发及相关文件的 PR 验证；完成后可在该次运行的 Artifacts 中下载 x64 安装包，不会自动发布 Release。安装、启动及 Pi 的 PTY/RPC 功能仍需在 Windows 实机验证。

## 使用

应用从 `$HOME/.pi/projects.yaml` 加载项目；首页不自动启动 Pi。点击项目直接进入终端，未打开时启动 Pi 子进程，已打开时复用现有工作区。一个项目目录最多运行一个 Pi 子进程。侧栏切换、返回首页和最小化不会停止后台 Pi；工作区的关闭按钮回收当前进程。可通过 `LURE_PI_PATH` 指定 Pi 可执行文件。

支持深浅主题、项目切换、输入法及故障恢复。终端保留鼠标模式和尺寸同步，只展示终端；对话模式提供当前项目历史、正文、新建与切换，实际会话操作由 Pi RPC 负责。模式切换先确认旧进程回收，历史切换不重启 RPC 进程。Rust 后端保留独立的只读对话列表查询能力，不依赖 RPC 连接。xterm.js 不原生支持 Kitty Graphics，当前不显示 Kitty 内联图片；文件链接可交由系统默认应用打开。

## 验证

```sh
pnpm test
pnpm build:web
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

工程边界见 [架构概览](docs/overview.md)，当前界面规则见 [UI 规约](docs/ui-design.md)。
