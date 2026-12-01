# Lure 工程结构概览

## 产品边界

Lure 打开项目时直接进入终端，通过 Rust PTY 启动普通交互式 Pi，由 xterm.js 展示。每个项目目录最多一个 Pi 子进程，不复制 Pi 的认证、模型调用、Agent、工具执行与会话持久化能力。Rust 保留独立的只读对话列表查询，不修改会话文件。

## 模块

- `crates/lure-pi-runtime`：独立于 GUI 的执行边界。登录 shell 环境合成、Pi 定位、PTY 启动、输入输出、尺寸、后台停止与确认回收使用运行代次、目录租约和 reaper；`SessionIndex` 只读查询指定存储目录内属于 canonical 项目的 v3 会话元数据。
- `crates/lure-desktop`：Tauri 窗口、IPC、桌面会话注册表、项目 YAML 和系统打开适配。
  - `bridge`：canonical 目录与运行代次、原始字节 Channel、资源回收确认。runtime sink 仅向队列投递，独立转发线程调用 IPC。
  - `session_queries`：`list_chat_sessions(path, storage)` 在后台查询会话列表，无需活动进程；范围不可用返回错误，单文件异常计入 skipped，不提供正文或会话切换。
  - `project_catalog`、`project_store`：目录唯一性、名称回退、YAML 兼容和独占临时文件原子写入。
  - `links`、`opener`：纯路径/网址形态识别和系统打开白名单。
- `frontend/lib/sessions.ts`：桌面会话投影、启动/停止竞态与旧代次隔离，不理解 Pi 会话语义。
- `frontend/components/terminal.tsx`：持久 xterm 实例、FitAddon、终端事件、输入法、粘贴和主题。
- `frontend/components/ui`：shadcn 风格的本地 UI 组件；Radix 负责模态交互和焦点。
- `frontend/styles.css`：Tailwind CSS 语义色、字体、动态效果与无障碍降级。

## 数据路径

```text
打开项目 → Pi TUI ↔ Rust PTY ↔ PiRuntime ↔ Tauri 字节 Channel ↔ xterm.js
显式查询 → session_queries → SessionIndex → 只读会话列表元数据
```

桌面注册表与 canonical 目录独占租约保证同一项目仅有一个终端。终端输出不提前解码 UTF-8，xterm 是唯一 VT 状态机。

## 生命周期

每次启动产生独立桌面运行 id 和 runtime RunId；关闭后忽略旧输出。项目切换和返回首页不回收终端。重启先关闭并确认回收。输入输出故障不等于退出，退出不等于回收完成。只有 runtime 的 Cleaned 证明资源回收成功；超时保留 canonical 目录隔离。窗口关闭和退出在后台等待回收。

启动和命令、输出队列仍为无界队列；当前不承诺高吞吐下的应用级内存上限。运行时不保证清理所有脱离终端的后代进程。

## 安全与存储

- Tauri 能力只赋予本地 main 窗口，未开放 shell 或通用文件系统前端插件。
- CSP 禁止远端脚本、iframe 和对象；系统链接由 Rust 白名单处理。
- 项目列表为 `$HOME/.pi/projects.yaml`；不创建 Pi 配置目录。
- 原子保存之前生成候选集合，失败不登记；损坏 YAML 的既有备份逻辑保留。不支持多应用实例并发编辑项目列表。
- 列表查询显式接收项目目录与存储目录，不猜测存储路径、不启动 Pi、不持久化索引；不从终端输出推断当前会话。
- 窗口位置尺寸由 Tauri 插件写到应用配置目录，剪贴板图片只写系统临时独占文件。

界面、快捷键与协议兼容范围见 [UI 规约](ui-design.md)。

## 验证

```sh
pnpm test
pnpm test:coverage
pnpm build:web
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

真实 Pi PTY 冒烟测试通过 `LURE_RUN_REAL_PI_PTY=1 cargo test -p lure-pi-runtime --test real_pi` 显式启用。
