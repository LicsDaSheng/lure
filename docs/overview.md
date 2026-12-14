# Lure 工程结构概览

## 产品边界

打开项目可直接浏览历史或新建本地草稿，不会启动 Pi。用户明确进入已保存会话时，Lure 以原工作目录启动或复用 `pi --mode rpc --session <文件>`。同一项目可以有多个连接，但同一 Pi 会话只能有一个活进程。Lure 不实现 Pi 的认证、上下文、工具执行与会话持久化，不创建 PTY，也不修改 Pi 的会话文件。

## 模块

- `crates/lure-pi-runtime`：登录 shell 环境、Pi 定位、会话租约、有界 RPC JSONL 传输、后台停止及确认回收。只读查询会话页，校验规范化 cwd、文件身份与 Pi ID。
- `crates/lure-desktop`：Tauri IPC、项目目录登记与系统打开。`managed_chat` 持有活连接、工作信号、空闲时钟、待确认请求与运行代次；`session_queries` 在进程之外查询有界历史页；`display` 裁剪正文；`attachments` 管理分片暂存；`image_preview` 有界生成缩略图。
- `frontend/lib/workspace.ts` 区分侧栏展开项与当前视图；同一工作台承载项目引导、草稿和对话。`SessionSidebar` 使用原生运行状态展示跨项目忙碌会话，`ProjectHistory` 只加载展开项目的一页元数据。`chat.ts` 和 `managed-chat-bridge.ts` 跟踪草稿、运行回执与当前视图订阅；对话区只挂载当前可见会话。

## 数据路径与预算

```text
浏览项目 → query_project_sessions → 只读会话页
新建草稿 → Lure 草稿目录 → 首次提交 → 独立 Pi RPC --session-id → 核对原生文件后加入历史
进入会话 → 校验引用 → 独立 Pi RPC → get_state 核对身份
当前正文 → get_messages 或增量事件 → Rust 投影 → poll_chats → 当前视图
```

JSONL 按 LF/CRLF 分帧，帧最大 16 MiB，另限制 JSON 结构大小。应用最多同时拥有 6 个活连接或待确认回收的子进程。后台不排队正文；前景一次只允许一份正文查询，旧响应排空后按视图代次丢弃。单次拉取和原生待拉取队列各最多 32 条／1 MiB 展示数据，控制事件单独处理。React 只展示最近 100 条／1 MiB，图片不以原始 Base64 进入对话状态。

## 生命周期

每次启动分配不同的 `RunId`。离开视图不取消后台工作；空闲连续 30 秒后才开始回收。只有 runtime 的 `Cleaned` 证明可以复用名额，超时隔离旧连接。重进或发送时恢复原会话，不重播可能已经提交的命令。停止生成与关闭连接分开；切换代理或退出会等待回收所有连接；切换代理会打断任务时先请求确认。WebView 重载不停止原生连接。运行时不保证清理所有继承资源的后代进程。

## 安全与存储

- Tauri 能力只赋予本地 main 窗口，未开放 shell 或通用文件系统前端插件。
- CSP 禁止远端脚本、iframe 和对象；系统链接由 Rust 白名单处理。
- 项目列表为 `$HOME/.pi/projects.yaml`。草稿和未确认的首次提交保存在 `~/.pi/lure/drafts`；Tauri 开发模式使用 `~/.pi/lure-dev/drafts` 和独立的草稿锁，附件使用 Tauri 本地数据目录的 `development` 子目录。两种模式都不保存正式会话副本，也不改变 Pi 原生会话路径。
- 原子保存之前生成候选集合，失败不登记；损坏 YAML 的既有备份逻辑保留。不支持多应用实例并发编辑项目列表。
- 列表查询接收项目目录；Rust 使用登录 shell 环境和已确认配置解析 Pi 存储路径，不启动 Pi、不持久化索引；当前会话状态以 RPC 为准。
- 窗口位置尺寸由 Tauri 插件写到应用配置目录。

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

真实 Pi 会话隔离测试使用独立配置与临时历史，仅请求状态和消息，不发模型请求：

```sh
LURE_REAL_PI_PATH="$(command -v pi)" cargo test -p lure-desktop real_pi_restores_independent_sessions_and_wakes_same_identity -- --ignored --nocapture
```

此测试验证同项目两个已有会话并行、重复进入复用、正常空闲回收后按原 ID 恢复、正文不串线，以及项目关闭确认回收。
