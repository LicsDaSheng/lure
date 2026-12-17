# 开发与验收

## 环境与命令

开发要求 Node.js >=26.0.0，pnpm 10.32.1。

Phase 0 初次验证环境：macOS 27.0.1（Apple Silicon），Node.js 22.23.0，pnpm 10.32.1。Electron 40.9.3 自带 Node.js，不能以开发机 Node 的测试结果代替 Electron 验证。Pi Durable、Pi AI 和 Chord 同步锁定为 1.10.0。

从仓库根目录执行 `pnpm install --frozen-lockfile`。使用 pnpm 10 时需允许 `electron` 和 `esbuild` 的安装脚本，项目已配置白名单。首次安装要能访问依赖仓库和 Electron 下载源。桌面测试需要图形会话，直接使用项目安装的 Electron，不需要另外安装浏览器。

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 启动 Electron 与本机渲染开发服务器 |
| `pnpm typecheck` | 检查 Node、Preload、Web 和测试类型 |
| `pnpm check:frontend` | 对整个工作区执行前端提交门禁 |
| `pnpm lint` / `pnpm format` | Biome、导入边界和前端门禁检查 / 自动格式化和安全修复 |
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

`pnpm package` 仅用于本机验证。未签名应用可能被其他机器的系统安全策略阻止。

## Desktop release

[Desktop release 工作流](../.github/workflows/release.yml) 使用 `.nvmrc` 和 `package.json` 中锁定的 pnpm。在原生 Windows x64、macOS Apple Silicon 和 Intel runner 上分别安装 Electron、检查类型并构建。Windows 产物为 NSIS `.exe`，macOS 为 `.dmg`，另附各自的 `.blockmap` 和汇总的 `SHA256SUMS`。Windows 未做 Authenticode 签名；macOS 仅为 ad-hoc 签名，未使用 Developer ID 或公证。

- **手动试构建**：工作流进入默认分支后，在 GitHub → Actions → Desktop release → Run workflow 选择分支。`version` 留空取 `package.json`；`base_tag` 留空自动选择基线。下载运行页面中的 `installer-*` 和 `patches-and-checksums`，不会创建 Release。
- **自动发布**：推送形如 `v0.5.0` 或 `0.5.0` 的新标签，构建版本取标签去掉 `v` 的部分，不改写仓库版本。全部平台和补丁验证通过后，使用内置 `GITHUB_TOKEN` 创建 GitHub Release；仅发布任务申请 `contents: write`，不覆盖已有 Release。

```sh
# 在包含工作流的待发布提交上执行，版本号仅为示例
git tag v0.5.0
git push origin v0.5.0
```

### 使用差分补丁

每个平台分别选取版本号低于目标版本、带同名规则安装包的最高正式 Release。首次发布或没有匹配的旧包时跳过该平台的补丁。手动指定 `base_tag` 时必须是包含三个匹配安装包的较早正式 Release。补丁生成后，工作流会用原包还原并与新包逐字节比对。

`.patch.zst` 是**安装包之间的二进制差分**，不直接修改已安装应用，`.blockmap` 也不是可单独安装的补丁。需要保留文件名中指定的旧版原始安装包，安装支持 `--patch-from` 的 Zstandard CLI，将补丁与旧包放在同一目录。例如：

```sh
# macOS Apple Silicon
zstd -d -M1024MB --patch-from=Lure-0.5.0-macos-arm64.dmg Lure-0.5.0-to-0.5.1-macos-arm64.dmg.patch.zst -o Lure-0.5.1-macos-arm64.dmg
shasum -a 256 Lure-0.5.1-macos-arm64.dmg
```

```powershell
# Windows x64
zstd -d -M1024MB --patch-from=Lure-0.5.0-windows-x64.exe Lure-0.5.0-to-0.5.1-windows-x64.exe.patch.zst -o Lure-0.5.1-windows-x64.exe
Get-FileHash Lure-0.5.1-windows-x64.exe -Algorithm SHA256
```

比对目标 Release 的 `SHA256SUMS`，一致后再打开还原出的安装包。没有对应旧包或校验不符时，请直接下载完整安装包。此工作流不提供应用内自动更新。

## 前端提交门禁

安装依赖时，`prepare` 为当前仓库配置 [.githooks/pre-commit](../.githooks/pre-commit)。已有自定义钩子路径或非示例钩子时会保留原配置，需在已有的 pre-commit 中调用 `node scripts/frontend-gate.mjs --staged` 并传递失败退出码。已安装依赖的检出可用 `pnpm run prepare` 启用。

提交时检查整个 Git 暂存快照，部分暂存的文件只检查将要提交的内容。执行 `pnpm check:frontend`、`pnpm lint` 或 `pnpm check` 时检查工作区，包含未被 Git 忽略的新文件。违规会列出文件、行号、规则和修复提示。检查不会修改文件或暂存区。

- **R1**　仓库内全部 `.ts`、`.tsx`、`.css` 文件最多 1,000 行，包括测试和插件。空行、注释计入行数，末尾换行不会额外增加一行。
- **R2**　3、4、6、8 位十六进制颜色只能写在 [theme.css](../src/renderer/styles/theme.css)。检查 CSS、JS/TS 及 JSX/TSX 字面量、HTML 内嵌样式与脚本。组件用 `var(--令牌名)` 引用。独立图像资源和文档不参与样式检查。
- **R3**　共享选择器只能在指定样式表中定义。完整清单以 [frontend-rules.mjs](../scripts/frontend-rules.mjs) 的 `shared` 为准。新增共享组件时在此登记归属并补充[规则测试](../scripts/frontend-gate.test.mjs)。

| 归属文件 | 受保护的样式示例 |
| --- | --- |
| `src/renderer/styles/theme.css` | `:root` 和根主题变体 |
| `src/renderer/styles/global.css` | `body`、`#root`、全局 `button`、`.panel`、`.row`、开关和共用按钮 |
| `src/renderer/styles/workspace.css` | 工作区、消息气泡、输入框、发送按钮、选择器和 Git 状态 |
| `plugins/markdown/markdown.css` | Markdown 内容、代码块和标题 |
| `plugins/tools/coding-cards.css` | 工具步骤、活动摘要、终端与状态 |
| `plugins/tools/code-block.css` | 代码工具栏、Diff 行与共享高亮样式 |

规则检查选择器实际作用的元素。例如页面可以定义 `.panel .local-title` 和 `.local-toolbar button`。在页面中重写 `.local-toolbar .model-button:hover` 会违反 R3。组合选择器、媒体查询、`:is()` 和 `:where()` 中的目标也会检查。

## 运行边界

- `out/main/index.js` 按需启动同目录的 `agent.js`。健康检查在独立进程中运行离线模型，使用系统临时目录的 `session.sqlite`。验证通过后才握手；请求按 ID 匹配。超时或进程退出不会自动重发。
- SDK 的 SQLite 入口为 `@earendil-works/pi-durable/storage/sqlite/node`。预览使用 `readOnly: true` 的 Harness 和 `conversation(ROOT_CONVERSATION_ID, ...)`，不调用 `submit`、`wait` 或 `resume`。项目历史按记录 ID 从新到旧分页，每批读取 100 条底层记录，优先按用户输入分轮，并保持工具调用与结果在同一页。加载早期消息不会重新执行工具。
- Renderer 通过 `window.lure` 的受限接口操作项目、对话、模型和设置，不直接访问文件系统或启动 Shell。沙箱 Preload 内联 Zod 契约；主进程只接受目标窗口、主框架和预期页面的请求。新增操作需同步更新 Schema、桥接、控制器、用例和测试。
- 应用库 `app.sqlite` 与 SDK 会话库独立。应用库迁移按序执行，失败回滚，遇到更新的版本拒绝启动。后续变更前先备份应用库；升级 SDK 前用旧会话副本验证重开和恢复。不要直接修改 SDK 表。
- 测试使用临时目录。Playwright 设置 `NODE_ENV=test` 和 `LURE_TEST_ROOT`，并传入独立的 Chromium `--user-data-dir`。不要把测试根目录指向真实工作区或生产数据。

## Phase 3 工具执行验收

项目会话直接注册 Pi Durable 的 `CodingTools`，通过 `NodeExecutionEnv` 执行。项目根目录仅是默认工作目录，Lure 不额外限制文件工具的访问路径或命令超时。Electron 渲染进程的沙箱不限制 Agent 的文件工具和本机 Shell。

- `pnpm check`：类型检查、静态检查通过；Vitest 18 个文件、54 项测试通过。`tests/integration/project-tools.test.ts` 覆盖文件读写与编辑、跨目录访问、Shell 工作目录、退出码、超时、输出截断和历史重开不重放。
- `pnpm test:e2e`：构建成功，5 项通过，1 项跳过。桌面测试通过本地兼容网关验证默认工具调用、结果展示、新建与切换会话、历史重开。未指定 `LURE_BINARY`，未执行打包应用图标测试；本轮未复验安装包或真实模型账号。

## Phase 0 本机验证记录

在上述 macOS arm64 环境中，清空依赖和构建产物的源码副本使用本机缓存执行 `pnpm install --offline --frozen-lockfile`、`pnpm check` 和 `pnpm test:e2e` 通过。开发服务器实测显示「离线验证成功」。原工作区的冻结安装、检查、覆盖率、四入口构建、桌面测试和未签名打包均通过。

Vitest：9 个文件、19 个测试通过；行覆盖率 95.13%，语句 91.38%，分支 80.29%，函数 90.69%。Playwright 分别验证构建目录和 `Lure.app`：页面无 Node 全局、离线自检成功、强制终止 Agent 后显示断线、手动重试恢复、主题重启保留、退出后 Agent 进程消失。其他平台尚未验证。
