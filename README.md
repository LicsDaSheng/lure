<p align="center">
  <img src="assets/logo.svg" width="88" alt="Lure Logo" />
</p>

<h1 align="center">Lure</h1>

<p align="center">
  <strong>让 AI 并行处理多个编程任务，随时看清每一步改动。</strong>
</p>

<p align="center">
  <a href="#特性">特性</a> ·
  <a href="#快速试用"><strong>快速试用</strong></a> ·
  <a href="#使用指南">使用指南</a> ·
  <a href="https://github.com/LicsDaSheng/lure/releases">查看发布版本</a> ·
  <a href="https://github.com/LicsDaSheng/lure/issues">反馈建议</a> ·
  <a href="https://github.com/LicsDaSheng/lure">⭐ Star Lure</a>
</p>

Lure 是一款本地优先的 AI 编程桌面工作区。打开本地 Git 仓库，或[通过 SSH 添加远程项目](#通过-ssh-添加远程项目)，接入你常用的模型，就能让一个对话修 Bug、跑测试，同时在另一个对话里尝试新功能。每个任务都可以有自己的分支和工作目录。

![Lure 工作区示例：在对话中展开搜索结果乱序问题的修复过程，查看代码差异和测试命令](assets/lure-workspace.png)

*示例项目：一句话描述搜索结果乱序的问题，展开执行记录，就能看到 Agent 读了什么、改了哪几行、跑了哪条测试命令。*

## 特性

演示使用示例数据，点击右侧图片可查看完整截图。

<table>
<tr>
<td width="50%" valign="middle">

### 并行 Worktree

新功能写到一半，线上来了个 Bug？从 `main` 新建 Worktree 并行修复，不影响原目录里未提交的改动。

[新建 Worktree →](#从指定分支新建-worktree)

</td>
<td width="50%">
  <a href="assets/lure-worktree.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/worktree.webp" type="image/webp" />
    <img src="assets/lure-worktree.png" alt="在 atlas-web 的新对话中从 main 新建 Worktree，准备修复搜索结果乱序" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 任务队列

测试还在跑？直接补一句「也测一下连续点击」，再把代码审查排到这轮任务之后。

[安排后续任务 →](#补充当前任务或排队执行)

</td>
<td width="50%">
  <a href="assets/lure-task-queue.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/task-queue.webp" type="image/webp" />
    <img src="assets/lure-task-queue.png" alt="给当前任务补充连续点击两次的测试，再将代码审查排到后续执行" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### SSH 远程开发

Agent 在你的电脑上调用模型，通过 SSH 在 GPU 服务器上改参数、跑训练、查显存。数据集不必下载到本机。

[连接服务器 →](#通过-ssh-添加远程项目)

</td>
<td width="50%">
  <a href="assets/lure-remote-gpu.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/remote-gpu.webp" type="image/webp" />
    <img src="assets/lure-remote-gpu.png" alt="在 gpu-box 上将 batch_size 从 32 调到 8，查看配置差异、单步训练命令和峰值显存" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 执行轨迹

Agent 说「测试通过」？在轨迹中找到对应命令，直接核对原始输出、退出码和通过的测试数。

[查看执行详情 →](#在轨迹中核对命令输出)

</td>
<td width="50%">
  <a href="assets/lure-trace.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/trace.webp" type="image/webp" />
    <img src="assets/lure-trace.png" alt="在轨迹中定位 pnpm test search，查看退出码 0 和 4 项测试通过的输出" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### CodeMode 批量操作

让 Agent 用一段脚本检查多个包，只列出缺少测试脚本的路径。展开卡片就能看到脚本、每次文件读取和最终结果。

[试用 CodeMode →](#用-codemode-批量处理项目文件)

</td>
<td width="50%">
  <a href="assets/lure-codemode.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/codemode.webp" type="image/webp" />
    <img src="assets/lure-codemode.png" alt="展开 CodeMode 卡片，查看 JavaScript 和 5 次文件读取，找出缺少 test 脚本的 docs 和 utils 包" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 多模型切换

接入 OpenAI Codex、DeepSeek 或兼容 OpenAI 的网关。为每个对话选择模型，按任务需要调整思考强度。

[配置模型与代理 →](#连接模型)

</td>
<td width="50%">
  <a href="assets/lure-models.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/models.webp" type="image/webp" />
    <img src="assets/lure-models.png" alt="在对话中选择 OpenAI Codex 模型、思考强度和快速模式" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 项目笔记

把复现步骤和回归测试存成项目笔记。换个对话或 Worktree，按标签就能找到，不用翻聊天记录。

[管理项目笔记 →](#整理项目笔记)

</td>
<td width="50%">
  <a href="assets/lure-notes.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/notes.webp" type="image/webp" />
    <img src="assets/lure-notes.png" alt="按搜索标签筛选项目笔记，打开置顶的搜索结果乱序复现与回归测试笔记" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 选段引用

把 Agent 的代码导览保存为笔记。下次提问时，只选中相关的两行调用链发给模型，不必粘贴整篇导览。

[保存并引用回答 →](#把回答保存为笔记并引用选段)

</td>
<td width="50%">
  <a href="assets/lure-note-reference.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/note-reference.webp" type="image/webp" />
    <img src="assets/lure-note-reference.png" alt="将地点搜索调用链保存为项目笔记，再选取其中两行添加到新对话" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 全局知识

把排查方法发布为全局知识。换个项目再提到「请求乱序」，Lure 会在本机匹配相关条目，供你预览和引用。

[跨项目复用知识 →](#匹配和引用全局知识)

</td>
<td width="50%">
  <a href="assets/lure-knowledge.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/knowledge.webp" type="image/webp" />
    <img src="assets/lure-knowledge.png" alt="输入搜索结果乱序的问题，预览两条相关知识的匹配词和适用条件" width="100%" />
  </picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 跨项目搜索

记得任务名，忘了在哪个仓库？输入关键词就能搜索项目名、路径和对话标题，折叠的旧对话也能找到。

[找回历史对话 →](#快速找回对话)

</td>
<td width="50%">
  <a href="assets/lure-session-search.png"><picture>
    <source media="(prefers-reduced-motion: no-preference)" srcset="assets/features/session-search.webp" type="image/webp" />
    <img src="assets/lure-session-search.png" alt="在侧栏搜索关键词，找回原本折叠的对话「搜索框支持键盘导航」" width="100%" />
  </picture></a>
</td>
</tr>
</table>

**更多特性**

- **子代理**：把代码排查和测试审查分给不同的子代理，在主对话里查看进度、追问或停止任务。
- **文件预览**：在对话旁打开只读文件标签，点击「引用路径」把文件的相对路径插入输入框。
- **工作区终端**：在当前工作区运行命令，关闭面板后终端仍会继续运行。暂不支持 Windows 终端。
- **端口转发**：仅在 SSH 远程项目中显示。点击输入框上方的「端口转发」，把远程服务转发到本机 `127.0.0.1`，即可在本机浏览器里预览远程应用。

## 快速试用

### 下载桌面版（推荐）

[**前往最新版下载页 →**](https://github.com/LicsDaSheng/lure/releases/latest)

在 **Assets** 中按系统和芯片选择安装包：

- **macOS（Apple 芯片）**：`Lure-版本号-macos-arm64.dmg`
- **macOS（Intel 芯片）**：`Lure-版本号-macos-x64.dmg`
- **Windows x64**：`Lure-版本号-windows-x64.exe`

### 自动更新

安装版会在启动约 30 秒后检查 GitHub Releases，之后每 6 小时检查一次。发现新正式版时，Lure 会在后台下载匹配当前系统和芯片的安装包，校验大小和 SHA-256 后提示你重启。

- **重启并更新**：会停止当前任务和终端，请先保存工作。更新完成后 Lure 会重新打开。
- **稍后提醒**：继续使用当前版本，下次检查时再提醒。正常退出不会安装更新。

macOS 请先把 `Lure.app` 拖到「应用程序」再启动。若安装目录不可写，Lure 会在访达中显示已下载的安装包，方便手动安装。源码开发版不检查更新。

### 从源码启动

准备好 Git、Node.js **22.21.1** 和 pnpm **10.32.1**，在终端运行以下命令启动 [`dev` 分支](https://github.com/LicsDaSheng/lure/tree/dev) 的开发版：

```sh
git clone --branch dev https://github.com/LicsDaSheng/lure.git
cd lure
pnpm install --frozen-lockfile
pnpm dev
```

首次安装依赖时会自动下载 Electron。

主检出的开发数据保存在 `~/.lure-dev/`。在 Git Worktree 中运行 `pnpm dev` 时，每个工作树使用独立的 `~/.lure-dev/profiles/<路径哈希>/`，避免不同分支相互升级数据库。终端会打印实际目录。首次启动需单独配置模型、添加项目，同一工作树重启会保留这些设置。安装版仍使用 `~/.lure/`。

## 使用指南

### 连接模型

首次打开「模型设置」时直接选择提供商，已配置后点击「添加提供商」继续接入。OpenAI Codex 和 DeepSeek 官方配置各支持一个账号，OpenAI 兼容网关可以添加多个。

| 模型服务 | 连接方式 |
| --- | --- |
| OpenAI Codex | 使用有相应权限的 ChatGPT 账号授权，无需 API Key |
| DeepSeek | 填入 DeepSeek API Key |
| OpenAI 兼容接口 | 填入网关地址，按需填写 API Key，点击「获取模型列表」，勾选需要的模型后「保存并启用」。不提供目录时可手动添加模型 ID（每行一个） |

- **管理模型**：点击提供商进入详情，按名称或 ID 搜索、筛选并批量启停模型。筛选后的批量操作只影响匹配项，开关对所有项目生效。新接入的兼容网关只启用勾选和手动添加的模型；后续同步的新模型需手动启用。已有网关保留原启停设置和同步策略。
- **图片输入**：在提供商详情里选择「支持视觉」可筛选能接收图片的模型。兼容网关可在模型右侧「··· → 图片输入」选择「自动」「开启」或「关闭」。默认按网关 `/models` 返回的 `input_modalities` 判断，未声明时按纯文本处理。手动设置优先，刷新目录不会覆盖，同名模型在不同网关互不影响。
- **常用与默认**：点击星标，在对话模型菜单的对应提供商下置顶。通过模型右侧「··· → 设为新对话默认模型」可为新的空白对话预选模型，不替换已有会话或草稿的选择。
- **测试模型**：「获取模型列表」和「测试连接」只访问目录，不代表已获得模型使用权限。在模型右侧「··· → 测试模型」确认后，会发送一次不带项目或会话内容的简短推理请求，可能产生费用。
- **管理连接**：关闭提供商开关可暂时停用，保留凭据；「··· → 断开连接」移除本机凭据并保留目录，「删除配置」同时移除目录。
- **无需认证的网关**：新增时将 API Key 留空即可。编辑已有配置时，地址不变且留空会保留原密钥；要移除密钥，勾选「无密钥连接」并保存。更换地址或协议后不会沿用旧密钥，需要重新选择模型。
- **建议使用 HTTPS**：HTTP 会明文传输对话内容和所填的 API Key。仅在可信网络中使用远程 HTTP，测试或保存前请勾选风险确认。本机回环地址（如 `http://127.0.0.1:8000/v1`）无需确认。

> **OpenAI Codex 授权前，请先确认本机网络能访问 OpenAI。** 如需使用本地代理，在「设置 → 通用设置」中打开「启用网络代理」，填入代理地址（例如 `http://127.0.0.1:7890`，端口以实际配置为准）。点击「测试代理连接」，测试通过后点击「保存代理设置」，再回到「模型设置」授权。
>
> Lure 的代理设置适用于 Codex 令牌请求，不会改变系统浏览器的代理设置。如果浏览器打不开登录页，请检查浏览器或系统的网络设置。

点击对话输入框下方的模型入口，按提供商选择模型，在右侧调整思考强度。悬停只预览，点击立即生效，按 Esc 或点击外部关闭。新选模型默认使用「中」，若不支持则取可用档位的中间项。

支持快速模式的 Codex 模型可在右侧切换 **⚡ 1.5×**。新对话或切换模型时默认关闭，发送后随对话保存。快速模式向 Codex 请求优先处理，不改变思考强度，会消耗更多额度；实际提速取决于模型和账号权限。

> **只打开可信项目。** Agent 默认可以用你的系统权限读写文件、执行命令和访问网络，无需逐次确认。Worktree 用于分隔代码改动，不是安全沙箱。对话和笔记保存在本机，但发送给模型的上下文可能包含代码、工具输出和引用的资料。

### 在消息中添加文件

点击输入框左下角的「+」可多选文件。普通文件会在光标处插入可编辑的 `@"路径"`，工作区内使用相对路径，工作区外使用绝对路径。**发送时只附带路径，不附带文件全文。** Agent 按需读取，读取结果可能会在后续请求中发给模型。

- 本机选择的 PNG、JPEG、GIF、WebP 会显示缩略图，和粘贴图片一样**发送图片内容**。需使用支持视觉的模型，每条最多 4 张，每张不超过 20 MB。
- SSH 项目的「+」只浏览、搜索远端工作区，选中的文件（包括图片）均引用远端相对路径，不上传本机文件。

也可以直接输入 `@` 搜索工作区文件或目录。新建 Worktree 时，需等首次发送、工作区创建完成后才能选文件。

### 使用 Skills

在「设置 → Skills」中打开本机技能目录。例如，创建 `~/.lure/skills/review/SKILL.md`：

```markdown
---
name: review
description: 审查代码变更，查找行为回归和缺少的测试。
---
先核对需求和变更范围。按严重程度列出问题，给出位置、复现条件和测试建议。
```

- **按需读取**：模型先看到名称、描述和路径，任务匹配时才用 `read` 读取文件。可在 YAML 中加 `disable-model-invocation: true` 设为仅手动。`description` 和正文必填，省略 `name` 时使用所在目录名。
- **手动指定**：在输入框键入 `@` 并选中技能，出现标签才算引用。可以只发送标签，也可以带文字、文件、图片或参考资料。一次最多 4 个，每个文件不超过 32 KiB，合计不超过 64 KiB。与 `@"路径"` 不同，选中的正文会随消息发给模型并保存在会话中；补充和排队时也会固定当时的内容。若发送前文件或来源变化，请刷新后重新选择。
- **来源与优先级**：默认只启用用户技能。仅对可信项目开启项目技能；可按项目覆盖全局设置。依次查找工作目录的 `.lure/skills`、`.pi/skills`、本层至最近 Git 根的 `.agents/skills`（非 Git 项目只查本层），再查用户目录。同名取首个有效项。设置中可以刷新并查看跳过原因。
- **用户目录**：依次扫描 `~/.lure/skills`、可选的 `~/.config/pi/skills`、`~/.agents/skills`、Claude Code 的 `~/.claude/skills`、Codex 的 `~/.codex/skills`、DeepSeek Harness 的 `~/.dsh/skills` 和 Hermes 的 `~/.hermes/skills`。这些目录共用「用户技能」开关，只有 `~/.config/pi/skills` 需要额外开启「兼容 Pi Roam 目录」。
- **执行位置**：SSH 项目只从远端工作目录和远端用户目录发现技能。新 Worktree 在创建后加载自己的目录；首次发送前不能借用原目录的标签。来源开关控制发现和注入，不限制普通文件工具的访问权限，也不会删除历史消息。Lure 不会自动运行技能附带的脚本。

### 从指定分支新建 Worktree

打开一个至少有一次提交的 Git 仓库，新建对话。在输入框上方将「本地目录」切换为「新建 Worktree」，再选基准分支，例如 `main`。发送第一条消息时，Lure 会从所选提交创建独立分支和工作目录，不会复制原目录里未提交的改动。

如果要在另一个对话里继续同一份改动，选择「复用已有 Worktree」。两个对话会共享这个目录，注意不要同时修改同一个文件。

### 补充当前任务或排队执行

任务运行时，输入新要求，按执行时机选择发送方式：

- **补充当前任务**（`Enter`）：例如「也测一下连续点击两次的情况」。
- **后续执行**（macOS 用 `⌥ + Enter`，Windows / Linux 用 `Alt + Enter`）：例如「测试通过后，审查这次改动，重点检查异常处理」。

点击左侧「项目」旁的「排序与筛选」，勾选「仅运行中」。折叠的项目会显示运行中的任务数，展开后能看到哪些对话正在生成。取消筛选后，还能看到已完成未读、执行失败或等待恢复的对话。

### 查看子代理进度和追问

试着说「请派两个子代理，一个排查请求顺序，一个检查回归测试」。主对话会在任务卡里显示进度和报告摘要。重新分派给已有成员时，新任务会显示在本轮卡片中。点击任务行进入子对话，或从输入框上方的「全部子代理」查看当前和已归档的成员。

- 主对话分派的普通任务会自动回报。直接追问的回复默认留在子对话；点「引用到主对话」会把回复追加到原草稿，不会自动发送。
- 点击顶部名称可切换子代理。按 `Esc` 或点「主对话」返回，各自的输入草稿会保留。
- 任务行的停止按钮只停止该子代理。「仅停主任务」保留后台任务，「停止全部」还会撤回待处理消息。运行中归档也会停止该子代理，取消归档不会重新执行任务。

### 模型请求失败时继续任务

遇到临时故障，输入框上方会显示自动重试的倒计时和次数。重试期间任务仍在运行，侧栏以橙色图标标记。你可以等待，也可以点击停止按钮终止任务。

如果仍未成功，点击「重试并继续」可从已有结果继续，无需重发原消息。若有其他可用模型，也可以先点击「切换模型」，选好后再点击「重试并继续」。输入框中的草稿不会随重试发送。

### 通过 SSH 添加远程项目

- **你的电脑**运行 Lure 和 Agent，使用本机配置向模型服务发起请求。无需在服务器上配置模型 API Key。
- **远程服务器**以 SSH 登录账号的权限读写项目文件、执行 Git 命令和运行训练脚本。

1. 在本机配置好系统 SSH 或 SSH Agent，确认能免密登录目标服务器，例如 `ssh gpu-box`。
2. 点击左侧「项目」旁的「SSH 机器」，填写主机名或 SSH 别名。已有机器时，先点「添加机器」。
3. 点击「检查主机指纹」，通过可信渠道核对指纹后再点「信任并连接」。首次连接时，Lure 会在服务器上自动部署远程执行工具 `pi-env`。
4. 在「远程目录」中填入服务器上的项目路径，例如 `/srv/projects/atlas-vision`，点击「添加远程项目」。发送任务前，核对输入框上方的项目名和机器名，例如 `atlas-vision · gpu-box`。

![在「SSH 机器」中填写 gpu-box，测试连接后添加远程目录 /srv/projects/atlas-vision](assets/lure-ssh.png)

连接 GPU 服务器后，遇到训练显存不足时，可以在远程项目的对话里说：

> 把 `configs/train.yaml` 里的 `batch_size` 从 32 调到 8，只跑一步训练，告诉我峰值显存。

模型请求从本机发出，但 Agent 读取的远程代码和命令输出仍可能随请求发送给所选模型服务。

### 在轨迹中核对命令输出

在对话区右上角点击「轨迹」。如果使用 0.6.0 版，先展开右侧栏，再切到「轨迹」。找到 `pnpm test search` 对应的工具记录，点击查看命令、退出码和测试输出。点击「定位到对话」可跳回对应消息，按 `Esc` 返回记录列表。

「轨迹」按顺序展示已加载的输入、模型回复和工具结果，不受对话详细程度影响。可以按轮次和耗时核对每一步，也可以点击上下文中的「工具与全局指令」查看该次调用时的指令原文。「项目指令」只显示字数。需要查找更早内容时，先点击「加载更早的消息」。

### 用 CodeMode 批量处理项目文件

项目和 Worktree 对话默认提供 CodeMode。试试「用 codemode 批量检查各包的 package.json，只列出没有 test 脚本的路径」。展开 CodeMode 卡片可查看原始 JavaScript、子调用状态和脚本输出。

脚本在独立 QuickJS Worker 中运行，默认限时 60 秒，最长 300 秒。它仍可通过现有工具在项目所在机器上写文件、执行命令；停止或失败不会撤销已完成的操作。子调用摘要不等于完整输出或文件 Diff，中断后未确认的操作需要自行核对。

### 整理项目笔记

在右侧栏切到「笔记」，就能一边看对话，一边搜索和编辑项目笔记。按 `⌘ + Shift + N`（Windows / Linux 用 `Ctrl + Shift + N`）可打开或收起笔记，按 `Esc` 从笔记返回对话。笔记保存在本机，不用提交到仓库。

在目录中可以按标签筛选或继续编辑多份草稿。切换标签不会丢失未发送的消息或未保存的笔记草稿。草稿保存在本机应用的浏览器存储中，清除应用数据会移除草稿。按 `⌘ / Ctrl + S` 保存笔记，保存后才会生成新版本。出现冲突时可以对照最新版手动合并，也可以转为新笔记。

展开「笔记设置」可调整本项目的 Agent 笔记工具权限，默认允许读取、新建和修改。选择「读取和新建」后，工具无法修改已有笔记。此设置只约束笔记工具，用户主动添加的引用仍会随对话发送。移入回收站后历史正文仍保留在本机，永久删除不会清除草稿和已发送的对话内容。

### 把回答保存为笔记并引用选段

点击左侧「项目」旁带加号的文件夹图标，选择一个熟悉的本地仓库。在新对话中选好模型，试试这条消息：

> 请只阅读代码，不要修改文件。找出这个项目的启动入口，沿着一次典型的用户操作，列出从界面到数据存储经过的关键函数和文件。最后告诉我，改动这条路径后应该跑哪些测试？

展开执行记录，看看它读过哪些文件。如果这份导览值得留下，点击回答下方的「保存为笔记」，Lure 会在右侧栏打开笔记草稿。核对标题和正文后，点击「保存笔记」。只想保存其中一段？先选中那段文字，再点击「保存为笔记」。

下次在同一项目里开新对话时，点击输入框里的「引用资料」，在「项目笔记」里搜索这份导览。点击标题预览全文，也可以拖选一段，再点「添加引用」。光标会回到输入框，已有草稿不变。空白时可以点「总结要点」或「给出方案」填入可编辑的问题。点击引用标签可核对内容，点 × 可移除。

### 匹配和引用全局知识

点击左侧「全局知识」即可搜索、编辑或发布知识。输入问题并稍作停顿，Lure 会在本机根据当前消息匹配已发布的全局知识。有匹配时，点击「查看 N 条相关知识」，核对匹配词、适用条件和正文，再决定是否添加。消息超过 2000 字时不会自动匹配，仍可在「引用资料」中手动搜索全局知识。匹配和预览不会调用模型，只有确认添加的资料才会作为引用随本条消息发送。

### 快速找回对话

每个项目默认显示最近 6 个对话，当前选中和运行中的对话也会保留在列表里。点击「展开其余 N 个对话」查看全部，或用放大镜搜索项目名称、路径和对话标题。搜索范围包含已折叠的对话。

点击侧栏右上角的按钮可收起侧栏，给代码差异留出更多空间。拖动侧栏右边缘可调整宽度，双击恢复默认宽度。

## 一起打磨 Lure

如果 Lure 帮你解决了一个实际问题，欢迎点亮仓库右上角的 **[⭐ Star](https://github.com/LicsDaSheng/lure)**，让更多开发者发现它。

也欢迎[提交 Issue](https://github.com/LicsDaSheng/lure/issues/new)，告诉我们：你把什么任务交给了 Lure？哪一步还需要频繁切回编辑器或终端？
