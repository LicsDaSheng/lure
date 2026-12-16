# Lure

Lure 是本地优先的 AI Agent 桌面工作区。支持选择本地项目、配置模型服务商、在同一项目中新建和切换对话，以及重开历史记录。

**Phase 3：工具执行已完成。** 项目对话直接使用 Pi Durable 内置的 `read`、`write`、`edit` 和 `bash`。可以在对话中查看工具状态、输出预览和命令退出码。Phase 4 的会话可靠性工作仍在进行，详见[阶段进度](docs/architecture.md#11-阶段进度)。

> **仅打开可信项目。** Agent 默认可读写文件并执行命令，无需再次确认。本机 Shell 使用当前用户权限，项目目录只是起始工作目录，命令可访问项目外文件和网络。工具结果可能发送给所选模型服务商。

## 启动

使用 Node.js 26.0.0 或更高版本和 pnpm 10.32.1，在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

首次安装需要获取 Electron。看到「离线验证成功」表示子进程已用真实 Pi Durable 和 SQLite 完成一次写入、关闭及只读重开。自检不需要 API 密钥。若显示「连接中断」，点击「重试」重新启动 Agent。

开发数据在 `~/.lure-dev/`，打包应用使用 `~/.lure/`。macOS 上关闭窗口不会退出应用，使用 ⌘Q 退出。

- [开发、测试与打包](docs/development.md)
- [架构与阶段范围](docs/architecture.md)
- [视觉规约](docs/ui-design.md)
