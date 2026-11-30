# Lure 工程结构概览

## 产品边界

Lure 是已安装 Pi 的原生桌面终端客户端。应用不实现 Pi 的认证、模型、Agent、工具或会话语义；只在用户选择的项目目录中通过 PTY 启动普通交互式 `pi`，将输出交给 rio-vt，再由 GPUI-CE 绘制字符网格及图片。不使用 WebView、Tauri、前端运行时或并行 RPC 子进程。

项目列表存储在 `$HOME/.pi/projects.yaml`。Lure 不创建 `.pi` 目录，也不访问其中其他配置或 Pi 会话文件。

## Crate 与模块边界

Workspace 保持两个 crate；Pi 运行边界可独立于 GUI 编译和测试。

- `lure-pi-runtime`：普通交互式 Pi 的无 GUI 运行边界。私有 `env`/`launch` 负责登录 shell 环境缓存、动态代理补缺、Pi 定位、能力声明和启动计划；Tokio 仅用于环境查询。私有 `pty` 负责通用 PTY 字节、尺寸及 child/reader/waiter，不含 Pi 策略；`runtime`/`reaper`/`directory` 负责后台命令、停止、确认回收及进程级 canonical 目录占用。普通依赖仅 portable-pty、Tokio、thiserror，不依赖 desktop、GPUI、rio-vt 或图片库。
- `lure-desktop`：桌面领域规则、应用用例、终端模型及 GPUI 展示。
  - `project_catalog`：canonical 目录身份、名称回退、有序目录唯一性、登记候选与持久化端口。
  - `terminal_session`：不透明会话 ID、进程 generation、注册表、生命周期、连接健康、完整退出信息及只读状态投影。无 GPUI 或具体进程句柄依赖。
  - `terminal`、`input`、`links`：rio-vt 适配、网格、终端模式、协议回复、OSC 7501 活动记录、OSC 8 与路径形态识别、图片变化和 placement。终端只依赖终端调色板与统一 `CellMetrics`，不包含 GPUI 字体、窗口、纹理或项目 YAML。
  - `application`：先保存后提交项目登记、Pi `/new`/`/resume` 快捷命令路由、会话用例与唯一事件入口。`sessions/runtime_port` 将每次运行事件绑定到不可变的桌面 session/generation，并通过原有无界消息队列递送；不持有 worker、reaper 或目录资源隔离副本。
  - `desktop`：GPUI 页面、焦点、输入法、当前窗口手势、项目切换弹框、字体/塑形、网格几何、行绘制缓存及窗口布局存储。
  - `platform`：项目 YAML DTO/存储、剪贴板文件、系统链接目标适配和应用级图片资源管理。
  - `main.rs`：应用入口与桌面组装；`lib.rs` 显式暴露领域与应用边界供测试使用。

## 会话与运行资源

1. 首页不自动启动 Pi。打开目录通过注册表复用启动中、运行中或已退出但未关闭的会话；切换仅更改活动 ID，不搬移会话字段。返回首页和最小化不停止进程。
2. 前后台使用相同事件入口，以 ID 和 generation 隔离迟到输出。生命周期与连接健康分开；读写/resize 故障不伪造进程退出。首页筛选依据进程存活，OSC 7501 working 仅细化徽章。
3. `PiRuntime`/`PiRun` 在后台执行启动、输入、resize 和输出转发。每个 controller 一个 runtime 保持环境缓存作用域；每次 start 分配进程级唯一 `RunId`，不作为桌面会话 ID 或 lifecycle。独立停止信号不依赖阻塞写入完成；PTY waiter 持有 child，先等待退出、排空并 join reader，最后发布退出信息。自然退出保留图文；重启清除旧代次资源。
4. 关闭立即移出打开集合；reaper 在后台保留启动/转发线程及目录占用，join 并取得成功清理结果后才确认回收。重启等待确认，不与旧进程并行启动。窗口关闭只请求和回收自身会话；macOS 无窗口应用存活与 Dock 重开仍使用原窗口行为。
5. 关闭确认超时为 5 秒。超时显示既有故障提示，不当作回收完成、不无限重启，关闭再打开也不能绕过目录占用。迟到回收成功释放占用，允许后续手动重试。启动回滚无法确认 child 回收、运行任务 panic 或回收控制线程丢失时无法证明安全，目录保守隔离至应用进程结束。
6. runtime 在 worker 内规范化并占用目录，别名不能绕过；租约默认不释放，只有 reaper join 成功且确认全部清理才释放。自然退出仍保有租约，直到 stop/Drop。StartFailed、输出断开和 Exited 都不是 Cleaned。会话 ID 在应用进程内唯一。窗口内使用同一目录唯一索引；后台运行资源的目录占用跨窗口生效，避免 Dock 重开时旧资源尚未结束就创建第二个 Pi。

Unix 使用 portable-pty 的 `Child::kill` 对直接子进程发送 SIGHUP 并升级终止，而不是只发送 SIGHUP 的 cloned killer。Windows 使用 portable-pty 的进程终止能力。此协议不保证终止所有后代、脱离终端的进程或完整进程树；后代持有 PTY 时，reader 可能继续等待，此时保持超时诊断与目录隔离，不能报告已回收。

输出与命令通道仍为无界通道，不丢弃正常终端字节。停止信号不依赖消费者排空队列；高吞吐下仍可能积压，当前不承诺应用级队列内存上限。

## Pi 启动环境

环境优先级为登录 shell 捕获（失败回退宿主环境）→ 系统代理仅补缺 → 扩展最终 PATH → 清理宿主终端探测变量及 `PI_PROGRAM_STATUS` → 设置 Lure 的 TERM、COLORTERM、TERM_PROGRAM 与 `PI_HYPERLINKS`。shell/代理查询有超时，超时显式终止并等待查询子进程。

显式宿主 `LURE_PI_PATH` 优先于合成环境中的覆盖值，其次使用最终 PATH 定位 Pi；相对 PATH 项以目标工作目录解析。定位和实际执行使用同一环境，不添加 RPC 参数。错误不包含环境密钥或终端正文。环境查询的既有 kill/wait 异常结果仍被忽略；正常超时路径有 PID 回收测试，但不承诺操作系统异常时的完整查询回收证明。

## 图片与展示

GPUI Global 持有 `GraphicsResourceManager`，资源键隔离会话、generation 和 image ID；同一图的多个 placement 共用纹理。主/alternate screen 切换依靠 rio-vt 的纹理内容标识和重新上传语义，包含相同 ID 的跨屏恢复测试。

转换前检查尺寸、像素长度、乘法溢出与单图 16 MiB 上限；显示层拒绝同 ID 新版本时也失效旧纹理，避免新 placement 绑定旧像素；每会话 64 MiB、全应用 256 MiB 使用确定性 LRU。只有提交可见绘制才更新访问序号。全局淘汰可选择其他窗口或后台会话；释放记录保留所属会话，通知实际所属窗口移除自己的 atlas 条目，不能由当前窗口代为清理。逻辑缓存字节与待 atlas 释放字节分别统计。

这些上限约束额外转换及显示缓存，不等于 rio-vt 解码前内存上限。当前 rio-vt 0.5.32 Kitty 解析具有 10,000 像素边长和 400 MiB 载荷/解码相关限制；终端适配设置其图片存储预算为 64 MiB，仍不能把它解释为单图解码前的 16 MiB 限制。

## 项目存储

`register_project` 保存候选目录集合成功后才提交内存，失败不启动新项目。名称表单失败时的关闭行为保持不变。YAML 使用同目录随机独占临时文件、同步写入与原子替换；损坏内容先备份至独占文件，备份失败禁止覆盖。格式、名称回退、列表顺序及加载时过滤不可用目录的策略保持兼容。不支持多应用实例并发编辑项目列表；原子替换不能防止丢失更新。

界面与终端交互约束见 [`ui-design.md`](ui-design.md)。

## 验证

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace
cargo test -p lure-pi-runtime
cargo tree -p lure-pi-runtime --edges normal,build
```

会话控制器使用窄运行端口替身验证关闭、迟到事件、重启隔离、最新尺寸、协议回复和退出保留。runtime 内部替身验证阻塞写入时独立停止、迟到启动、清理错误/断链、未知回滚、目录隔离与跨实例别名；私有 PTY 保留真实 shell 和 Unix/python 像素 winsize 测试。公共 runtime API 与真实 desktop adapter 均用隔离子测试进程注入合成 Pi 脚本验证生产接线，不需要 Pi 安装或模型服务。panic 隔离用例验证测试构建的 unwind；release profile 的 panic=abort 会结束整个应用，不承诺恢复。GPUI 测试使用受控事件而非唤醒测试调度器的 OS 线程，检查实际关闭回调、两个测试窗口之间的 atlas 淘汰、预编辑覆盖层、单次文本提交及链接/拖选/鼠标报告接线。默认测试平台不派发原生 Dock reopen，且不光栅化真实字形；这些测试不替代原生窗口、输入法及真实 GPU 人工冒烟。

真实 Pi PTY 冒烟已归属启动策略所在 crate，需显式启用：

```bash
LURE_RUN_REAL_PI_PTY=1 cargo test -p lure-pi-runtime --test real_pi
```

需要真实模型服务的链接冒烟独立启用：`LURE_RUN_LIVE_PI_LINKS=1 cargo test -p lure-desktop --test live_pi_links`。默认测试不要求模型认证或网络请求。
