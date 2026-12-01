# Lure

基于 Tauri 2、React、xterm.js 与 Rust PTY 的 Pi 桌面终端。界面使用 shadcn 风格组件和 Tailwind CSS，项目可选择终端模式（Pi 原生 TUI）或对话模式（Pi RPC 结构化消息），不从终端画面解析聊天内容。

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

## 使用

应用从 `$HOME/.pi/projects.yaml` 加载项目；首页不自动启动 Pi。点击未打开项目后选择终端或对话模式，再启动对应 Pi 子进程；已打开项目直接进入。一个项目只运行一种模式，关闭并回收后才能更换模式。侧栏切换、返回首页和最小化不会停止后台 Pi；工作区的关闭按钮回收当前进程。可通过 `LURE_PI_PATH` 指定 Pi 可执行文件。

支持深浅主题、项目切换、模式选择、输入法及故障恢复。终端保留鼠标模式和尺寸同步；对话支持流式回复、Markdown、代码复制、工具详情、发送/停止与扩展确认。Pi 负责历史持久化，应用仅在配置目录保存聊天会话路径关联；两种模式不自动共享上下文。自定义 TUI 扩展请使用终端模式。xterm.js 不原生支持 Kitty Graphics，当前不显示 Kitty 内联图片；文件链接可交由系统默认应用打开。

## 验证

```sh
pnpm test
pnpm build:web
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

工程边界见 [架构概览](docs/overview.md)，当前界面规则见 [UI 规约](docs/ui-design.md)。
