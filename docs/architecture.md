# Lure 桌面应用重构与工程初始化方案

版本：1.0

## 1. 产品目标

Lure 是本地优先的 AI Agent 桌面应用。用户以本地项目目录为工作区，在项目下建立多个会话，查看执行过程，并在应用重启后继续工作。本地优先指项目索引、会话与配置由本机管理；使用远程模型时，推理请求仍会发送给所选服务商。

## 2. 技术栈与版本策略

| 领域 | 选型 | 用途 |
| --- | --- | --- |
| 语言与构建 | TypeScript 严格模式、pnpm、electron-vite | 分别构建 Main、Preload、Renderer 与 Agent 入口 |
| 桌面与分发 | Electron、electron-builder | 开发运行、资源归档、本机打包 |
| Agent | `@earendil-works/pi-durable`、`@earendil-works/pi-ai`、`@earendil-works/chord` | 持久化执行、模型调用、SDK 所需的文档状态与上下文 |
| 前端 | React 19、Tailwind CSS 4、CSS Variables | 组件、布局及主题 |
| 交互 | Radix UI、Lucide React、Zustand | 无样式基础组件、图标、跨组件 UI 状态 |
| 契约 | Zod、TypeScript | 进程间消息运行时校验和静态类型推导 |
| 持久化 | SQLite | 应用库优先使用 `node:sqlite`；会话库使用 Durable 提供的 Node SQLite 存储入口 |
| 质量保障 | Biome、Vitest、Testing Library、Playwright | 静态检查、单元与集成测试、组件测试、桌面端到端测试 |

Pi Durable 的公开 API 仍处于实验阶段。初始化时核验 npm 可获得的版本、依赖约束及模块导出，精确锁定 Electron 和 Pi 相关依赖，提交 `pnpm-lock.yaml`，在 `package.json` 声明开发 Node.js 与 pnpm 版本。

开发机 Node.js 与 Electron 内置 Node.js 是两个运行环境。版本选择以主进程和 Utility Process 都能实际加载所需模块为准。重点验证 `node:sqlite`、Durable 存储入口、ESM 导入、子进程入口路径和打包资源。开发环境与打包应用均须通过兼容性验证。

## 3. 初始化目录结构

下列目录在 Phase 0 全部建立。没有源码的目录使用 `.gitkeep` 纳入版本控制，加入实际文件后移除占位。文件树列出基础配置和关键入口，具体业务文件随对应阶段增加。

```text
lure/
├── assets/
│   └── logo.svg
├── docs/
│   ├── architecture.md
│   ├── development.md
│   └── ui-design.md
├── resources/                      # 桌面打包资源
├── src/
│   ├── main/                       # Electron 主进程
│   │   ├── index.ts
│   │   ├── windows/                # 窗口创建、恢复、关闭
│   │   ├── menus/                  # 原生菜单和快捷键
│   │   ├── ipc/                    # IPC Controller 与路由注册
│   │   ├── services/               # 项目、会话、配置等业务用例
│   │   ├── repositories/           # 应用数据访问与实体映射
│   │   ├── database/               # 连接、事务、初始化
│   │   │   └── migrations/         # 有序数据库迁移
│   │   ├── runtime/                # Agent 进程托管、请求跟踪
│   │   └── security/               # 来源校验、凭据与权限策略
│   ├── preload/
│   │   ├── index.ts                # contextBridge 白名单
│   │   └── index.d.ts              # window.lure 类型声明
│   ├── renderer/
│   │   ├── index.html
│   │   ├── main.tsx
│   │   ├── App.tsx
│   │   ├── components/
│   │   │   ├── ui/                 # 按钮、输入框、弹窗等
│   │   │   └── common/             # 跨功能组合组件
│   │   ├── features/
│   │   │   ├── projects/
│   │   │   ├── sessions/
│   │   │   ├── conversation/
│   │   │   ├── composer/
│   │   │   ├── models/
│   │   │   ├── tools/
│   │   │   └── settings/
│   │   ├── layouts/
│   │   ├── hooks/
│   │   ├── stores/
│   │   ├── lib/
│   │   └── styles/
│   │       ├── theme.css
│   │       └── global.css
│   ├── agent/                      # 独立 Utility Process
│   │   ├── index.ts                # 进程消息入口及退出清理
│   │   ├── runtime.ts              # 直接初始化和调用 Pi Durable
│   │   ├── sessions.ts             # 会话实例与存储句柄
│   │   ├── models.ts               # 模型注册与选择
│   │   └── environment/            # 工作目录和本地执行环境
│   └── shared/                     # 不依赖运行环境的公共定义
│       ├── types/
│       ├── ipc.ts                  # 命令、请求、响应 Schema
│       ├── events.ts               # 事件 Schema
│       ├── errors.ts               # 可跨进程传递的错误码
│       └── constants.ts
├── tests/
│   ├── fixtures/                   # 离线模型、样例与隔离数据
│   ├── integration/                # 跨模块与存储集成测试
│   └── e2e/                        # Electron 端到端测试
├── .editorconfig
├── .gitignore
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json                   # 项目引用与公共严格选项
├── tsconfig.node.json              # Main、Agent 和构建脚本
├── tsconfig.preload.json           # 受限桥接环境
├── tsconfig.web.json               # Renderer，不引入 Node 全局类型
├── electron.vite.config.ts
├── electron-builder.yml
├── biome.json
├── vitest.config.ts
├── playwright.config.ts
└── README.md
```

单元及组件测试与源码同目录，使用 `*.test.ts` 或 `*.test.tsx`。构建输出、安装包、运行数据库、凭据和测试临时目录不提交。初始化时将 [主题文件](../src/renderer/styles/theme.css)原样迁移至 `src/renderer/styles/theme.css`，同步更新本文和视觉规约的链接。

## 4. 运行架构与依赖边界

```text
Renderer  ── window.lure ──  Preload  ── 受控 IPC ──  Main
   ▲                                                  │
   └──────────── 订阅事件、查询快照、命令响应 ──────────┤
                                                      ├─ Service → Repository → app.sqlite
                                                      ├─ 窗口、菜单、凭据、权限
                                                      └─ 进程管理 → Agent Utility Process
                                                                    ├─ Pi Durable / Pi AI
                                                                    ├─ 会话 SQLite
                                                                    └─ 本地工具执行环境
```

| 模块 | 允许的依赖与职责 | 禁止事项 |
| --- | --- | --- |
| `renderer` | React、浏览器 API、`shared`、`window.lure` | 导入 Node、Electron、数据库、SDK 或其他进程的实现 |
| `preload` | 受限 Electron 桥接 API、只读 Chord 客户端与打包后的 `shared` 契约 | 暴露通用 IPC、文件系统、命令执行或原始事件对象 |
| `main` | Electron、Node、`shared`、应用存储和 Agent 进程管理 | 执行 Agent 推理循环、解析或修改 Durable 内部表 |
| `agent` | Node、Pi SDK、`shared`；入口负责进程通信 | 直接依赖窗口、React、主进程服务或应用库 |
| `shared` | 可序列化数据、Zod、纯函数、公共常量与独立的 Chord 协议声明 | 引入特定进程、平台或 Agent SDK 的运行时代码 |

通过分环境 TypeScript 配置和静态导入限制检查边界。`agent/index.ts` 作为独立构建入口输出，主进程按构建后的实际路径启动它。沙箱 Preload 必须打包自身所需的共享代码，不能依赖任意 Node 模块加载能力。

### 4.1 主进程业务分层

| 层 | 责任 | 示例 |
| --- | --- | --- |
| IPC Controller | 校验调用窗口、解析参数、调用用例、转换错误 | `projects.open` |
| Service | 业务规则、权限检查、事务边界和跨模块协调 | 选择目录、规范化路径、识别重复项目 |
| Repository | 参数化 SQL、查询与实体映射；接收连接或事务句柄 | `ProjectRepository.findByPath`、`SessionRepository.listByProject` |
| Database | 建立连接、启用外键、执行迁移、提供事务与关闭能力 | `app.sqlite` |

项目、会话索引和偏好分别由对应 Repository 管理。Controller 不写 SQL，Service 不依赖 Electron IPC 事件对象，Repository 不调用窗口或 Agent。跨多个 Repository 的原子操作由 Service 使用同一应用库事务完成。不得持有数据库事务等待模型请求、子进程回复或用户输入。

### 4.2 Agent 进程管理

主进程通过 Electron `utilityProcess` 按需启动一个共享 Agent 进程，支持不同会话并行，同一会话的写操作串行。主进程管理启动握手、请求超时、退出检测和清理；Agent 按会话 ID 管理唯一可写实例。切换会话时，后台任务继续运行。共享进程故障会影响全部活动会话，主进程须逐一标记连接中断，不得静默重发消息。

Agent 进程隔离故障和计算负载。文件访问检查与本机 Shell 的权限边界见第 8 节。

## 5. Pi Durable 集成与会话生命周期

### 5.1 直接接入 SDK

`runtime.ts` 负责离线自检；`sessions.ts` 打开 Pi Durable 的 `Harness`，配置工具、执行环境和存储；`chat.ts` 配置会话模型和项目工作目录。会话库通过 `@earendil-works/pi-durable/storage/sqlite/node` 的 `openNodeSqliteStorage` 打开。具体签名以锁定版本为准。SDK 类型留在 Agent 侧（`src/agent/` 和 `plugins/tools/worker.ts`），跨进程只传递 Lure 所需的可序列化数据。

Pi Durable 负责模型轮次、任务调度、工具执行与记录、持久化及恢复机制。项目会话直接注册 SDK 的 `CodingTools`（`read`、`write`、`edit`、`bash`），使用 `NodeExecutionEnv` 运行。Lure 负责项目环境配置、会话组织、恢复决策与结果展示。

### 5.2 业务对象

- **Project**：用户确认的本地工作目录。路径由主进程规范化并校验可用性。
- **Session**：隶属一个 Project 的会话，对应一个独立存储目录。`sessionId` 标识会话，SDK 任务 ID 标识会话内的任务。
- **Run**：Lure 从发送或恢复开始到会话空闲的一次执行过程。`runId` 用于关联事件、排队和取消操作；在同一 Lure 运行中，Pi 可以连续执行多轮后续任务。

### 5.3 关键流程

1. **启动**：获取应用单实例锁，打开应用库并迁移，恢复窗口与项目索引。启动不遍历打开所有会话，也不自动执行待恢复任务。
2. **创建会话**：首次发送以本次运行 UUID 作为新会话 ID，主进程排他创建目录，写入 `creating` 索引，再请求 Agent 建立存储。成功后标记 `ready`；打开时按原 ID 核对索引与存储，不为缺失的历史自动建库。
3. **查看历史**：优先从已打开实例读取快照。未打开且只需预览时，按锁定版本使用只读模式，禁止触发调度。只读查看不得抢占另一写入者。
4. **发送**：校验项目归属、模型、权限及待恢复状态；同一会话已有运行时返回忙碌提示。发送时指定运行标识，增量由事件推送，发送请求在收到终态后返回会话快照。
5. **取消**：按 `sessionId + runId` 定位任务并向 SDK 请求取消。收到终态前显示“正在停止”。区分手动停止、无进度超时、心跳失联、进程异常退出和停止未确认；等待 15 秒仍未确认时隔离该会话，直到收到终态或 Worker 退出，不因单任务取消而回收其他会话。
6. **异常恢复**：先显示历史和未完成状态，用户选择恢复或放弃后再执行相应操作。提交新消息或等待任务也可能启动调度，因此不得用这些操作探测历史状态。外部文件和命令副作用不保证只发生一次；结果不明时先提示核查。
7. **退出**：窗口关闭与应用退出分开处理。退出时停止接收请求，协调运行任务、关闭会话句柄与子进程，再关闭应用库。超时保留待核查状态。应用退出后不承诺后台执行或定时唤醒。

### 5.4 项目对话与工具执行

发送和恢复执行没有总时长上限。主进程按请求独立检测 **10 分钟无进度**：新一轮生成、正文、思考、工具参数、工具状态或输出变化都会重新计时；重复快照、排队操作和心跳不算进度。Agent 的私有活动帧仅含请求 ID、序号和运行中命令的最长剩余超时，不传思考内容。显式设置超时的长命令允许在期限内静默执行，另留 15 秒上报结果；未指定超时的命令受无进度检测约束。模型请求仍使用 `timeoutMs: 120000`（具体语义由 Provider 决定），默认工具轮数上限仍为 200。

执行期间共享 Worker 每 15 秒接受一次心跳探测，距上次匹配响应达到 30 秒判定失联。主进程长时间挂起不计入心跳和无进度时钟。失联或异常退出后由用户核查历史并决定是否恢复，不自动重放操作。

打开项目时默认进入最近一次会话，也可以新建对话或切换到历史会话。新对话仅在首次发送时创建会话索引与独立的 Durable 库。用户选择的提供商实例、模型 ID 与思考档位跟随输入记录保存。主进程校验项目、凭据、模型启用状态和思考档位，只把本轮需要的访问凭据传给 Agent。Agent 通过 `configure` 更新模型和思考强度，按 `submit`、`watch`、`wait` 完成一次交互；界面按顺序展示思考、正文、工具状态和结果。每条助手回复仅提取服务商返回的非空、未脱敏 `thinking` 文本，不传递签名。思考通过对话进度帧更新，历史从 Durable 记录投影；仅显示界面实际观察到的思考用时，不用整条回复耗时替代。同轮工具调用并行执行，有依赖的操作需分轮调用。命令输出与文件读取结果的首屏预览分别保留末尾、开头最多 4096 个字符，可按需续取会话中保留的内容。

助手正文、中间说明和思考文本共用 `plugins/markdown/` 内置渲染插件，支持 GitHub 风格 Markdown，跳过原始 HTML，不加载外部图片或创建可导航链接。用户输入保留原文。时间线负责分组、折叠和计时，折叠时不挂载 Markdown 内容。

工具卡片位于 `plugins/tools/`，内置模块通过 `registerToolCard` 注册标题、状态、摘要、输入、详情和可选结果组件，不加载外部插件或 P4 运行框架。未知工具使用通用卡片，不转发任意参数。时间线按用户输入分轮，活动摘要展开后按原顺序展示步骤。运行中的命令从 Durable 实时槽读取受限输出，结束后改用已提交记录。

通用设置中的「对话详细程度」存入应用库 `settings.transcriptDetail`，对历史和进行中的对话统一生效，不改变模型思考强度或会话记录。1 档「精简回答」（默认）只在提交后显示最终回答，每轮中间说明、思考和工具合为一条可展开摘要。2～4 档实时显示正文和中间说明：2 档「活动摘要」合并正文之间的思考与工具；3 档「分组步骤」只合并连续工具，思考独立显示，流式展开、完成收起；4 档「逐项展示」逐条显示工具，思考默认展开。

`contract.ts` 为进程共享协议。`chat.toolDetail` 校验项目与会话归属，`worker.ts` 核对记录 ID、调用 ID、工具和详情类型，只从已提交的会话记录读取，不执行工具、不访问工作树。写入正文和图片仅在展开后传输。仅允许 PNG、JPEG、GIF 和 WebP 图片。文本每段最多 32768 个 UTF-16 码元，命令输出向前、其他文本向后续取。文件和差异每段最多 500 行。`edit` 从参数提取计划变更，从成功结果的 `details.diff` 提取实际变更，增删行数在截断前统计。前端按可见区域分段高亮代码，差异两侧独立着色，超长文本降级为纯文本。

当前 `chat` 接口按会话隔离草稿与生成状态，使用 `projectId + sessionId + runId` 和递增序号区分流式正文和工具记录；停止请求由终态确认。重新打开窗口时从主进程获取在途快照并等待原运行。终态后释放订阅、会话句柄和在途快照。打开历史先读取最新一页，向上滚动时按记录 ID 上界只读加载更早的消息。分页不占用会话写入锁，也不改变运行状态。恢复或放弃前再次核对待处理标识，只有选择恢复时才允许 SDK 使用原模型继续中断的生成。切换模型会延续上下文，切换提供商时界面提示上下文将发给新的服务商。

### 5.5 运行中消息

`chat.queue` 校验项目、会话和运行标识后，将操作转交该运行的可写实例。`steer` 在工具轮或回答结束时接入，`followUp` 等待最终回答后按 `one-at-a-time` 开启下一轮；两者均指定 `whenIdle: 'reject'`，不自动重发。`withdraw` 按提交 ID 撤回仍在该会话 inbox 的输入，不能停止已开始的任务。

队列展示来自 `pi.inbox`，随进度和在途快照同步；进入历史后显示为普通用户消息。初始提交完成后仍等待会话空闲，再读取最终失败状态。停止、放弃和失败撤回未处理输入；意外中断后只读显示待执行数量，确认恢复前不启动调度。

### 5.6 上下文管理

发送、继续与恢复时按当前模型窗口配置 Durable 自动压缩。预留量、近期保留量、后台提前量分别取 SDK 默认值和窗口的 1/6、1/4、1/5 中的较小值。手动压缩临时将近期保留目标降至最多 4096 tokens。实际切点由 SDK 选择，不拆开工具调用与结果。`waitForIdle` 不涵盖后台任务，因此关闭可写实例前还要等待后台压缩和摘要写入；停止时同步请求取消后台压缩。

`chat.compact` 复用会话写锁、运行标识、取消与终态回接。主进程核对会话归属和上次使用的服务商、模型，不接受任意模型配置、指令或路径。Agent 只提交 `compact()`，等待任务和写入回执，不提交对话输入。`pi.compaction` 的模型消息虽为 `user`，展示和历史断页均将其识别为摘要而非新问题。

`lure.context` 是通过 Durable `defineDoc` 定义的会话文档。原模型选择与输入或继续操作在同一提交中记录，旧会话缺失时跨页查找。终态按末条记录 ID 缓存估算用量和已落盘摘要次数。用量依据 `Conversation.context()` 的活跃消息，使用最新摘要之后的有效用量加后续消息估算，不能用会话累计费用或历史页大小代替。运行时仅在记录提交或压缩状态变化时同步，历史只读查询不启动调度。

## 6. 跨进程协议与界面状态

Renderer 仅通过 `window.lure` 访问白名单能力。Preload 对外暴露明确的方法，Main 校验来源、参数和资源归属；Main 与 Agent 使用独立消息通道，禁止转发任意渲染进程消息。`window.lure` 的接口契约如下：

| 命名空间 | 代表操作 | 返回或行为 |
| --- | --- | --- |
| `system` | `health` | 主进程和 Agent 就绪状态，不包含敏感环境信息 |
| `projects` | `open`、`list`、`setStatus`、`gitStatus` | 受控目录选择、按状态列出项目、归档与恢复、Git 状态 |
| `chat` | `list`、`history`、`older`、`toolDetail`、`levels`、`send`、`compact`、`queue`、`recover`、`stop`、`subscribe` | 会话索引、历史、档位、消息排队与撤回、流式正文、工具记录与终态 |
| `sessions` | `create`、`list`、`get` | 会话索引、历史快照与恢复提示 |
| `agent` | `send`、`abort`、`resume`、`subscribe` | 运行标识、控制结果、事件取消订阅函数 |
| `settings` | `get`、`update` | 可展示的偏好，不回传密钥 |
| `proxy` | `get`、`update`、`test` | 网络代理配置与无凭据的 HTTPS 隧道测试 |
| `models` | `get`、`save`、`refresh`、`login`、`usage` | 提供商配置、模型目录、受控授权状态及账户额度摘要，不回传已保存的凭据 |

- **命令**：包含 `requestId`、操作名与经 Schema 校验的参数。响应携带相同 ID，区分成功结果与结构化错误。超时不代表未执行，有副作用的请求不可自动重试。
- **事件**：按会话携带 `sessionId`、可选 `runId`、事件类型、流实例标识与递增序号。覆盖文本增量、工具状态和执行终态。流切换或序号缺失时重新获取快照；忽略过期流和重复事件。
- **订阅**：先订阅并暂存事件，再获取带序号的快照，之后仅合并更新的事件。组件卸载、切换会话或窗口销毁时清理监听器。高频文本增量合并渲染，终态不得丢弃。
- **错误**：区分参数无效、权限拒绝、会话忙碌、进程不可用、存储失败及需要恢复。界面显示可理解的操作建议，不传递原始异常堆栈、认证头或密钥。

### 6.1 对话读取与渲染

`src/shared/conversation-rpc.ts` 声明只读的 `lure.conversations`。主进程校验窗口、顶层 frame 和 URL 后，通过 Electron MessagePort 将 Chord Host 接到隔离的 Preload。窗口导航、页面退出或进程退出时释放连接。Renderer 不持有端口、Host、凭据或原始 SDK 对象。`history`（含等待指定运行终态）、`older` 和 `toolDetail` 经固定 RPC 方法复用原 Controller 的参数、资源归属及返回值校验。发送、压缩、排队、停止和恢复仍使用命令 IPC；主进程与 Agent 之间的任务控制、心跳、超时、Durable 监听和持久化协议不变。

主进程仅在运行期间按 `runId` 累积已投影的进度。一个桌面窗口共用一个 Chord 引用和 Watch，不为每张卡片建立连接。Chord 在主进程与 Preload 间同步状态差异；Preload 利用副本的结构共享，在序号连续且行序不变时只向页面转交变化的工具记录。重连重新取得在途值；序号不连续或记录不匹配时只读核对，不重放写命令。运行终态以命令响应或历史查询为准，不以 Watch 的删除为准。

`ConversationSource` 隔离数据来源。Zustand 管理项目、会话选择、草稿和命令状态；每个打开或后台执行中的会话共享一个 `ConversationModel`。已提交的行和轮次按稳定 ID 复用；实时正文、思考、队列、工具内容和摘要分别通过 `useSyncExternalStore` 订阅。同一帧先更新全部切片再通知。纯输出变化不重建时间线，折叠组仅订阅摘要。四档显示只改变行分组和挂载的订阅，不改变会话执行。

## 7. 数据存储与一致性

Lure 的生产业务数据统一存放在用户主目录下的 `.lure` 目录。主进程使用 `node:os` 的 `homedir()` 和 `node:path` 的 `join()` 解析根目录 `join(homedir(), '.lure')`，并将会话存储路径传给 Agent 进程。

| 平台 | 默认业务数据目录 |
| --- | --- |
| macOS、Linux | `~/.lure/` |
| Windows | `%USERPROFILE%\.lure\` |

开发环境使用独立的数据根目录，测试环境使用隔离的临时目录。Electron 和 Chromium 的运行时数据由 Electron 在默认的 `userData` 目录中管理。

```text
~/.lure/
├── app.sqlite
├── sessions/
│   └── <session-id>/
│       ├── session.sqlite
│       └── attachments/
├── logs/
└── cache/
```

| 数据 | 权威来源 | 约束 |
| --- | --- | --- |
| `projects` | 应用库 | 项目 ID、规范路径、名称、排序、最近访问时间、状态（`active` / `archived`）；路径去重 |
| `sessions` | 应用库 | 会话 ID、项目外键、标题、存储相对位置、创建状态、最近一次运行的停止原因（`stopReason`）、更新时间；按项目和时间索引 |
| `settings` | 应用库 | 非敏感偏好与配置版本 |
| `schema_migrations` | 应用库 | 记录有序迁移版本与执行时间，失败回滚并阻断不安全启动 |
| 消息、模型轮次、工具结果、任务与恢复状态 | Durable 会话库 | 只通过 SDK 访问，不由 Lure 迁移其内部表 |
| `model_providers`、`provider_models` | 应用库 | 提供商实例、手动模型、目录缓存和启用状态；刷新结果仅在运行时保留 |
| `model_provider_credentials` | 应用库与系统保护的凭据存储 | 应用库仅持久化 `safeStorage` 密文和凭据元数据，不保存明文 |

应用库与会话库没有跨库原子事务。创建中断时按索引状态和存储实际情况核对；缺失或损坏时提示修复，禁止自动创建空库覆盖历史。无索引的会话目录保留待核查，不自动清理。索引中的运行摘要仅用于显示，打开后以 Durable 状态校正。升级 SDK 前用历史样本验证重开与恢复，迁移前保留可恢复备份。

### 7.1 模型接入与启动刷新

工作区左侧为项目列表，设置入口在左栏底部；右侧为对话区。设置页右侧菜单可切换通用设置、模型设置和已归档项目。新增项目通过主进程原生目录选择器完成，规范路径去重并写入应用库。

归档只更新 `projects.status`，不修改项目目录、会话索引或会话库。工作区仅列出活跃项目及其对话。有运行中任务的项目暂不可归档。通过设置恢复或重新选择同一目录时沿用原项目 ID 和历史对话。

应用库没有提供商配置时，启动后直接打开模型设置；用户可稍后配置并返回工作区。已有模型缓存时先展示缓存，再后台刷新启用的提供商；网络失败不清空缓存，也不阻塞本地启动。不为刷新状态或全局默认模型另建表。

- OpenAI Codex：Agent 通过 Pi AI 发起浏览器 OAuth，主进程校验授权地址并打开系统浏览器。只有凭据加密落库后才读取 `openai-codex` SDK 目录；该目录不代表账号级可用性。已过期的凭据可在后台续期。
- DeepSeek：使用官方 Base URL 和手动填写的 API Key，通过 `/models` 发现模型。
- OpenAI 兼容模式：手动填写 Base URL、API Key 和模型 ID，可配置多个实例。支持 `/models` 的网关提供额外发现结果；网关不支持时保留手动模型。连接测试只读取目录，不调用推理接口。

输入框状态栏仅针对选中的官方提供商请求 `models.usage`。主进程复用凭据解密和续期逻辑，向 Codex 的 `/backend-api/wham/usage` 查询七天窗口，或向 DeepSeek 的 `/user/balance` 查询各币种总余额。仅返回周剩余百分比和重置时间，或币种和金额；不存储原始响应。相同提供商的请求在内存中合并缓存 30 秒，更换凭据或断开时失效。

### 7.2 应用网络代理

通用设置提供 HTTP 与 HTTPS 代理及绕过列表，默认关闭。仅填写一个代理地址时，两种协议共用该地址。配置保存在应用库 `settings`，不接受代理账号密码或 SOCKS 地址。主进程和 Agent 分别使用 Node.js `setGlobalProxyFromEnv` 配置网络客户端，作用于模型目录、流式对话及 OAuth 令牌请求，不修改系统浏览器设置。

启动时主进程在刷新模型目录前应用设置，Agent 在握手前加载已保存的配置。动态切换时等待 Agent 回执，再应用到主进程并持久化；写入失败恢复旧配置。测试连接不保存配置，只检查所填代理能否建立到 OpenAI 授权站点的 CONNECT 隧道，不验证登录或模型权限。

## 8. 桌面安全与视觉要求

- Electron 窗口启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。限制导航、新窗口、资源来源与外部链接协议；开发服务器地址不得进入生产配置。
- 模型凭据由主进程管理，优先使用 `safeStorage` 加密后保存。安全后端不可用或仅提供弱保护时不得静默降级为明文，首版拒绝持久化并提示检查系统密钥存储。只向需要执行请求的 Agent 提供必要凭据，不回显、不记录。
- 项目对话默认允许读写和执行命令，无需额外确认。主进程校验项目根目录并将其作为默认工作目录，而非访问边界。文件工具可以使用绝对路径、上级路径和符号链接访问项目外文件。`bash` 使用当前用户权限调用本机非交互 Shell，可访问项目外文件和网络，超时由工具调用参数指定。命令与输出会进入会话历史并发送给模型，请仅打开可信项目。
- 日志默认记录请求标识、阶段、耗时与脱敏错误，不记录完整对话、命令输出或密钥。模型生成的 Markdown、链接和工具结果均视为不可信内容。
- 遵循[视觉规约](ui-design.md)，默认使用 Lavender Light，深色使用 Graphite Dark。主题切换只改变颜色变量。使用纯色表面、细分隔线和[原始 Logo](../assets/logo.svg)。文字对比度至少 4.5:1，状态不单靠颜色表达，支持键盘焦点和减少动态效果。

## 9. Phase 0 实施顺序

各步骤先编写验证用例，再实现对应能力。

| 步骤 | 交付内容 | 验收重点 | 状态 |
| --- | --- | --- | --- |
| 1. 工程骨架 | 按第 3 节建立目录，配置严格类型检查、Biome 和测试工具 | 全新检出后可通过锁文件复现依赖 | **待补验收**：目录和配置已落地；干净副本冻结安装成功，但 Electron 无法启动。 |
| 2. 桌面启动 | 配置构建入口、基础窗口、受限 Preload、React 最小界面，迁移主题与更新链接 | 正常启动、切换主题、退出；页面无 Node 权限 | **已完成**：桌面端到端测试通过。 |
| 3. 业务分层 | 建立应用库、初始迁移和 Repository；以非敏感主题偏好的读写贯通 Controller、Service、Repository | 重启后偏好保留；非法参数与迁移失败可验证 | **已完成**：应用库、IPC 和桌面测试覆盖这些场景。 |
| 4. 独立进程 | 实现启动握手、健康检查、事件订阅与释放、异常退出处理 | Renderer 经 Main 获得真实子进程响应；异常不导致应用退出 | **已完成**：强制终止 Agent 后，窗口仍可操作，手动重试可恢复。 |
| 5. SDK 验证 | 使用真实 Durable 与临时 SQLite，以离线模型替代外部推理 | 完成一次测试会话、关闭并重开，历史可读，无真实密钥或计费请求 | **已完成**：只读重开后，模型调用总数仍为一次。 |
| 6. 构建与文档 | 完成本机未签名打包、启动冒烟、README 和开发说明 | 安装包或解包应用可启动，子进程能加载 SDK 与存储，退出无残留进程 | **已完成**：macOS arm64 解包应用通过验收；开发说明已记录复验命令。 |

## 10. 开发命令与验收

所有命令在仓库根目录执行。下列命令是初始化后的脚本契约。

| 命令 | 用途 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 从提交的锁文件复现依赖 |
| `pnpm dev` | 一条命令启动完整桌面开发环境 |
| `pnpm typecheck` | 检查全部运行环境与测试类型 |
| `pnpm lint` / `pnpm format` | 静态检查与格式化 |
| `pnpm test` / `pnpm test:coverage` | 单元、组件、集成测试及覆盖率报告 |
| `pnpm test:e2e` | Playwright 启动隔离的 Electron 应用并验证关键流程 |
| `pnpm check` | 类型检查、静态检查、单元与集成测试 |
| `pnpm build` | 构建生产环境的四个入口 |
| `pnpm package` | 构建并生成当前平台的可分发产物 |

### 验收清单

- [ ] 全新检出能按开发说明安装并启动，目录结构与本文一致；主题色值和 Logo 保持不变。已核对主题和 Logo 与迁移前逐字节一致；干净副本的启动问题见下方。
- [x] `pnpm check`、`pnpm test:coverage`、`pnpm build`、`pnpm test:e2e`、`pnpm package` 成功；记录实际测试环境与结果。
- [x] Repository 测试使用真实临时 SQLite，覆盖首次迁移、重复打开、失败回滚和偏好读写。
- [x] IPC 测试覆盖非法输入、非授权来源、重复订阅清理、超时和子进程退出；窗口依然可操作。
- [x] 离线测试只替换模型，不替换 Durable 和 SQLite；重开后可读历史，单纯查看不会触发新的模型调用。
- [x] 开发与打包应用都能启动 Agent、打开存储并正常退出；开发和测试运行均不向生产目录 `~/.lure/` 或用户项目目录写入应用数据。开发使用 `~/.lure-dev/`，端到端测试使用临时业务目录；工具执行测试仅在临时项目内写入测试文件。
- [x] 验收报告列明本机打包测试的平台、系统版本和验证结果。

早期复验记录（非最新工具执行验收）：macOS 27.0.1（26A434，Apple Silicon arm64）、Node.js 26.15.0、pnpm 10.32.1、Electron 40.9.3。现有工作区的上述五条命令均通过：Vitest 17 个文件、44 项测试通过，行覆盖率 76.98%；Playwright 对构建目录和未签名的 `Lure.app` 分别验证，均为 5 项通过。[开发与验收](development.md#phase-0-本机验证记录)保留了初次验证记录及打包复验命令。其他平台未验证。

干净源码副本中，`pnpm install --frozen-lockfile` 成功，但 `pnpm test:e2e` 启动 Electron 时报告 `Electron failed to install correctly`（缺少 `path.txt`），因此不勾选全新检出项。

## 11. 阶段进度

| 阶段 | 交付目标 | 当前状态 |
| --- | --- | --- |
| Phase 1：桌面工作区 | 窗口布局、项目选择、最近项目与会话索引 | **已完成**：工作区布局、原生目录选择、项目持久化及会话索引已落地；。 |
| Phase 2：真实会话 | 模型服务商、凭据、发送与流式展示、历史重载 | **已完成（文本会话）**：已接入 Codex、DeepSeek 和 OpenAI 兼容模式；凭据流程有集成测试，发送、流式展示和历史重载通过本地兼容网关端到端测试。本次未实测真实账号。 |
| Phase 3：工具执行 | 项目默认读写、文件编辑、命令执行与结果展示 | **已完成**：直接使用 Pi Durable 内置的 `read`、`write`、`edit`、`bash`，默认无需确认。支持本机 Shell、输出预览、退出码和历史回看。细粒度授权和手动取消命令不在本阶段范围内。 |
| Phase 4：会话可靠性 | 多会话并行、资源回收、异常中断、恢复确认和一致性核对 | **已完成**：同项目多会话并行、独立停止、窗口重连接回运行、终态释放资源、失联进程回收、异常中断后确认恢复或放弃，以及打开时核对索引与会话库。 |
| Phase 5：上下文管理 | 长对话用量感知、压缩与历史回看 | 已接入自动压缩、超限处理、手动压缩、摘要查看和跨页模型恢复。 |
| Phase 6：发布 | 性能、可访问性、兼容性、签名、公证和跨平台分发 | **部分完成**：已验证 macOS arm64 未签名解包应用；签名、公证、跨平台分发及发布级性能、可访问性和兼容性验收尚未完成。 |

各阶段以可独立验证的用户操作为交付单位。
