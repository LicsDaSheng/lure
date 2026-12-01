# Lure 工程结构概览

## 产品边界

Lure 打开项目时让用户选择终端或对话模式。终端通过 Rust PTY 启动普通交互式 Pi，由 xterm.js 展示；对话通过 Rust 管道启动 Pi RPC，由 React 展示结构化消息。每个项目目录只允许运行其中一种模式，不复制 Pi 的认证、模型调用、Agent、工具执行与会话持久化能力，不直接读取或修改 Pi 会话内容。

## 模块

- `crates/lure-pi-runtime`：独立于 GUI 的执行边界。登录 shell 环境合成、Pi 定位、PTY 启动、输入输出、尺寸、后台停止与确认回收共用现有运行代次、目录租约和 reaper。新增 `rpc` 负责有界 JSONL 分帧、独立 stdin/stdout/stderr 任务与停止信号；终端和 RPC 不共享字节传输层。
- `crates/lure-desktop`：Tauri 窗口、IPC、桌面会话注册表、项目 YAML 和系统打开适配。
  - `bridge`：canonical 目录与运行代次、原始字节 Channel、资源回收确认。runtime sink 仅向队列投递，独立转发线程调用 IPC。
  - `chat_protocol`、`chat_commands`：对话 IPC 命令白名单、类型校验与结构化事件；`chat_history` 原子保存项目与 Pi 会话路径关联。
  - `project_catalog`、`project_store`：目录唯一性、名称回退、YAML 兼容和独占临时文件原子写入。
  - `links`、`opener`：纯路径/网址形态识别和系统打开白名单。
- `frontend/lib/sessions.ts`：桌面会话投影、启动/停止竞态与旧代次隔离，不理解 Pi 会话语义。
- `frontend/lib/chat.ts`：对话请求关联、超时、运行状态与消息投影，按项目订阅并合并增量通知。
- `frontend/components/mode-picker.tsx`：统一模式选择入口；`frontend/components/chat`：分轮时间线、紧凑执行记录、Markdown/代码高亮、输入面板与扩展请求。`chat-timeline` 将有序 RPC 内容块投影为正文和活动组，UI 展开状态不参与运行时协议。
- `frontend/components/terminal.tsx`：持久 xterm 实例、FitAddon、终端事件、输入法、粘贴和主题。
- `frontend/components/ui`：shadcn 风格的本地 UI 组件；Radix 负责模态交互和焦点。
- `frontend/styles.css`：Tailwind CSS 语义色、字体、动态效果与无障碍降级。

## 数据路径

```text
选择模式
├─ 终端：Pi TUI ↔ Rust PTY ↔ PiRuntime ↔ Tauri 字节 Channel ↔ xterm.js
└─ 对话：Pi RPC ↔ Rust 管道 ↔ PiRuntime ↔ Tauri 记录 Channel ↔ React 消息列表
```

两种模式共用桌面注册表与 canonical 目录独占租约。终端输出不提前解码 UTF-8，xterm 是唯一 VT 状态机；对话输出仅按 LF/CRLF JSONL 分帧，保留跨包 UTF-8 与 U+2028/U+2029，单条记录上限 16 MiB。stderr 持续排空但不作为聊天消息或记录正文写日志。

## 生命周期

每次启动产生独立桌面运行 id 和 runtime RunId；关闭后忽略旧输出。项目切换和返回首页不回收终端。模式在运行期间固定，更换模式先关闭并确认回收。输入输出故障不等于退出，退出不等于回收完成。只有 runtime 的 Cleaned 证明资源回收成功；超时保留 canonical 目录隔离。窗口关闭和退出在后台等待回收。

启动和命令、输出队列仍为无界队列；当前不承诺高吞吐下的应用级内存上限。运行时不保证清理所有脱离终端的后代进程。

## 安全与存储

- Tauri 能力只赋予本地 main 窗口，未开放 shell 或通用文件系统前端插件。
- CSP 禁止远端脚本、iframe 和对象；系统链接由 Rust 白名单处理。
- 项目列表为 `$HOME/.pi/projects.yaml`；不创建 Pi 配置目录，不读取其他 Pi 文件。
- 原子保存之前生成候选集合，失败不登记；损坏 YAML 的既有备份逻辑保留。不支持多应用实例并发编辑项目列表。
- 对话只通过 RPC 获取历史；Pi 返回的 sessionFile 保存到应用配置目录的 `chat-sessions.yaml`，旧运行代次不可覆盖新关联。元数据损坏不会被自动覆盖，终端模式仍可用。
- 对话输入只开放 prompt、abort、get_state、get_messages、extension_ui_response，不提供任意进程或 RPC 命令入口。Markdown 不执行 HTML，不加载远程图片，扩展确认不自动批准。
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

真实 Pi RPC 握手通过 `LURE_RUN_REAL_PI_RPC=1 cargo test -p lure-pi-runtime --test real_pi_rpc` 启用，只读取状态与消息，不发送 prompt、不调用模型。
