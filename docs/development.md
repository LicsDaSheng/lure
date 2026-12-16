# 开发与验收

## 环境与命令

开发要求 Node.js >=26.0.0，pnpm 10.32.1。

Phase 0 初次验证环境：macOS 27.0.1（Apple Silicon），Node.js 22.23.0，pnpm 10.32.1。Electron 40.9.3 自带 Node.js，不能以开发机 Node 的测试结果代替 Electron 验证。Pi Durable、Pi AI 和 Chord 同步锁定为 1.10.0。

从仓库根目录执行 `pnpm install --frozen-lockfile`。使用 pnpm 10 时需允许 `electron` 和 `esbuild` 的安装脚本，项目已配置白名单。首次安装要能访问依赖仓库和 Electron 下载源。桌面测试需要图形会话，直接使用项目安装的 Electron，不需要另外安装浏览器。

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 启动 Electron 与本机渲染开发服务器 |
| `pnpm typecheck` | 检查 Node、Preload、Web 和测试类型 |
| `pnpm lint` / `pnpm format` | Biome 检查及导入边界校验 / 自动格式化和安全修复 |
| `pnpm test` / `pnpm test:coverage` | 单元、组件及真实 SQLite 集成测试 / V8 覆盖率 |
| `pnpm check` | 顺序运行类型、静态检查和 Vitest |
| `pnpm build` | 构建 Main、Agent、沙箱 Preload 和 Renderer 到 `out/` |
| `pnpm test:e2e` | 构建后用 Playwright 验证 Electron 桌面、项目会话、工具执行、网络代理与子进程生命周期 |
| `pnpm package` | 重新构建并生成当前平台的未签名解包应用，输出到 `release/` |

macOS arm64 下验证打包应用：

```sh
pnpm package
LURE_BINARY="$PWD/release/mac-arm64/Lure.app/Contents/MacOS/Lure" pnpm exec playwright test
```

这不是签名、公证或跨平台发布流程。未签名应用可能被其他机器的系统安全策略阻止。

## 运行边界

- `out/main/index.js` 按需启动同目录的 `agent.js`。健康检查在独立进程中运行离线模型，使用系统临时目录的 `session.sqlite`。验证通过后才握手；请求按 ID 匹配。超时或进程退出不会自动重发。
- SDK 的 SQLite 入口为 `@earendil-works/pi-durable/storage/sqlite/node`。预览使用 `readOnly: true` 的 Harness 和 `conversation(ROOT_CONVERSATION_ID, ...)`，不调用 `submit`、`wait` 或 `resume`。项目历史按记录 ID 从新到旧分页，每批读取 100 条底层记录，优先按用户输入分轮，并保持工具调用与结果在同一页。加载早期消息不会重新执行工具。
- Renderer 通过 `window.lure` 的受限接口操作项目、对话、模型和设置，不直接访问文件系统或启动 Shell。沙箱 Preload 内联 Zod 契约；主进程只接受目标窗口、主框架和预期页面的请求。新增操作需同步更新 Schema、桥接、控制器、用例和测试。
- 应用库 `app.sqlite` 与 SDK 会话库独立。应用库迁移按序执行，失败回滚，遇到更新的版本拒绝启动。后续变更前先备份应用库；升级 SDK 前用旧会话副本验证重开和恢复。不要直接修改 SDK 表。
- 测试使用临时目录。Playwright 设置 `NODE_ENV=test` 和 `LURE_TEST_ROOT`，并传入独立的 Chromium `--user-data-dir`。不要把测试根目录指向真实工作区或生产数据。

## Phase 3 工具执行验收

项目会话直接注册 Pi Durable 的 `CodingTools`，通过 `NodeExecutionEnv` 执行。`src/agent/project-policy.ts` 使用 `beforeTool` 检查项目根目录、文件路径和命令超时，不自行实现工具。Electron 渲染进程的沙箱不限制 Agent 启动的本机 Shell。

- `pnpm check`：类型检查、静态检查通过；Vitest 18 个文件、54 项测试通过。`tests/integration/project-tools.test.ts` 覆盖文件读写与编辑、项目路径检查、Shell 工作目录、退出码、超时、输出截断和历史重开不重放。
- `pnpm test:e2e`：构建成功，5 项通过，1 项跳过。桌面测试通过本地兼容网关验证默认工具调用、结果展示、新建与切换会话、历史重开。未指定 `LURE_BINARY`，未执行打包应用图标测试；本轮未复验安装包或真实模型账号。

## Phase 0 本机验证记录

在上述 macOS arm64 环境中，清空依赖和构建产物的源码副本使用本机缓存执行 `pnpm install --offline --frozen-lockfile`、`pnpm check` 和 `pnpm test:e2e` 通过。开发服务器实测显示「离线验证成功」。原工作区的冻结安装、检查、覆盖率、四入口构建、桌面测试和未签名打包均通过。

Vitest：9 个文件、19 个测试通过；行覆盖率 95.13%，语句 91.38%，分支 80.29%，函数 90.69%。Playwright 分别验证构建目录和 `Lure.app`：页面无 Node 全局、离线自检成功、强制终止 Agent 后显示断线、手动重试恢复、主题重启保留、退出后 Agent 进程消失。其他平台尚未验证。
