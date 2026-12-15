# Lure

本地优先的 AI Agent 桌面工作区。当前为 **Phase 0**：可启动桌面窗口、切换并保存主题、验证独立 Agent 和本地会话存储。尚不提供项目选择、真实模型对话或工具执行。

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
