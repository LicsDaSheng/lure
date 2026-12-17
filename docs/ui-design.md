# Lure 视觉与配色规约

- 默认使用 Lavender Light。Graphite Dark 使用石墨灰背景和低饱和蓝紫色。两种主题共用布局，保留 `light`、`dark` 两个偏好值。
- 在 [theme.css](../src/renderer/styles/theme.css) 中成对维护两套令牌。工作区、设置和插件直接使用这些变量。需要新增颜色时，按用途命名，并补齐两套主题和[对比度测试](../scripts/theme.test.mjs)。
- 使用纯色表面和细分隔线区分层级。蓝紫色用于主要操作、选中状态、当前轮次和焦点。品牌标志使用[原始 Logo](../assets/logo.svg)。
- 文字与背景的对比度至少为 4.5:1。状态不能仅靠颜色区分，键盘焦点必须清晰可见。
- 用户启用「减少动态效果」时，关闭动画和按压缩放。

## 颜色用途

| 场景 | 令牌与规则 |
| --- | --- |
| 阅读和导航 | `--sidebar`、`--content`、`--input`、`--popover` 区分表面。当前会话用 `--selected` 和左侧指示线，悬停用 `--hover`。 |
| 文字 | 标题用 `--heading`，正文用 `--foreground`，耗时、额度和摘要用 `--muted-foreground`。 |
| 交互 | `--primary` 用于可用的发送按钮和进行中的操作。禁用按钮使用 `--disabled` 和 `--disabled-foreground`，输入焦点使用 `--ring`。 |
| 工具与 Git | 普通变更只给圆点着色，冲突和失败显示明确文字。失败终端保留 `--terminal` 背景和 `--code-text` 输出，错误色用于状态、摘要和侧边线。 |
| Markdown 与文件 | 代码共用 `--syntax-*`。增删行单独使用 `--diff-*` 和加减号，避免将函数高亮误认作新增。 |

共享选择器的定义位置和提交检查见[前端提交门禁](development.md#前端提交门禁)。
