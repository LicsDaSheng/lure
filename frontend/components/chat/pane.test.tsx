import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ChatSessions, type ChatBridge, type ChatEvent } from "../../lib/chat";
import { ChatPane } from "./pane";
import { ExtensionRequest } from "./extension-request";
import { Markdown } from "./markdown";
const mocks = vi.hoisted(() => ({
  open: vi.fn(async () => {}),
  git: vi.fn(),
  preview: vi.fn(async () => "data:image/png;base64,fixture"),
}));
vi.mock("../../lib/bridge", () => ({
  openLink: mocks.open,
  queryProjectGit: mocks.git,
  readImagePreview: mocks.preview,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
beforeEach(() => {
  mocks.git.mockReset().mockResolvedValue({ kind: "noRepo" });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  });
});
function setup(
  getState: () => Record<string, unknown> = () => ({ isStreaming: false }),
  reference?: string,
  options?: { managed?: boolean; getMessages?: () => Record<string, unknown> },
) {
  let receive!: (event: ChatEvent) => void;
  const bridge: ChatBridge = {
    managed: options?.managed,
    start: vi.fn(async (_id, _path, callback) => {
      receive = callback;
      callback({ kind: "started" });
    }),
    send: vi.fn(async (_id, command) => {
      if (command.type === "get_state")
        receive({
          kind: "rpc",
          record: {
            type: "response",
            id: command.id,
            command: "get_state",
            success: true,
            data: getState(),
          },
        });
      if (command.type === "get_messages")
        receive({
          kind: "rpc",
          record: {
            type: "response",
            id: command.id,
            command: "get_messages",
            success: true,
            data: options?.getMessages?.() ?? { messages: [] },
          },
        });
    }),
    stop: vi.fn(async () => {}),
    saveImage: vi.fn(async (_file: File) => "/本地附件/截图 1.png"),
  };
  const sessions = new ChatSessions(bridge, vi.fn());
  const props = {
    path: "/a",
    projectName: "测试项目",
    reference,
    active: true,
    sessions,
    onClose: vi.fn(),
    onError: vi.fn(),
  };
  const view = render(<ChatPane {...props} />);
  return {
    ...view,
    bridge,
    sessions,
    props,
    receive: (event: ChatEvent) => act(() => receive(event)),
  };
}
it("正文与输入区使用居中的宽屏自适应容器", () => {
  const { container } = setup();
  const content = container.querySelector(".chat-viewport > div");
  const composer = screen
    .getByRole("textbox", { name: "发送给 Pi 的消息" })
    .closest(".mx-auto");
  for (const region of [content, composer]) {
    expect(region?.classList.contains("max-w-[72rem]")).toBe(true);
    expect(region?.classList.contains("w-full")).toBe(true);
    expect(region?.classList.contains("mx-auto")).toBe(true);
  }
});
it("历史超限只在正文顶部标记，不在输入区显示省略提示", () => {
  let truncated = true;
  const s = setup(undefined, "history", {
    getMessages: () => ({
      messages: [{ role: "user", content: "最近一条消息", timestamp: 1 }],
      truncated,
    }),
  });
  const context = screen.getByRole("group", { name: "当前项目与状态" });
  expect(within(context).queryByText(/仅展示最近内容/)).toBeNull();
  const marker = screen.getByRole("separator", { name: "部分正文未显示" });
  expect(marker.closest(".chat-viewport")).toBe(
    screen.getByText("最近一条消息").closest(".chat-viewport"),
  );
  truncated = false;
  act(() => s.sessions.resync(JSON.stringify(["/a", "history"])));
  expect(
    screen.queryByRole("separator", { name: "部分正文未显示" }),
  ).toBeNull();
});
it("客户端正文窗口达到上限时，也只显示正文边界", () => {
  setup(undefined, "history", {
    managed: true,
    getMessages: () => ({
      messages: Array.from({ length: 101 }, (_, index) => ({
        role: "user",
        content: `消息 ${index}`,
        timestamp: index,
      })),
    }),
  });
  expect(screen.queryByText(/仅展示最近内容/)).toBeNull();
  expect(
    screen.getByRole("separator", { name: "部分正文未显示" }),
  ).toBeDefined();
  expect(screen.queryByText("消息 0")).toBeNull();
  expect(screen.getByText("消息 100")).toBeDefined();
});
it("就绪后发送消息，组合输入不提交；工具和流式回复可见", async () => {
  const s = setup();
  const input = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  fireEvent.change(input, { target: { value: "检查项目" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "prompt" }),
  );
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(s.bridge.send).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ type: "prompt", message: "检查项目" }),
    ),
  );
  s.receive({ kind: "rpc", record: { type: "agent_start" } });
  s.receive({
    kind: "rpc",
    record: { type: "message_start", message: { role: "assistant" } },
  });
  s.receive({
    kind: "rpc",
    record: {
      type: "message_update",
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: "**正在检查**",
      },
    },
  });
  await screen.findByText("正在检查");
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_start",
      toolCallId: "tool1",
      toolName: "bash",
      args: { command: "pwd" },
    },
  });
  expect(screen.getByText("执行中")).toBeDefined();
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_end",
      toolCallId: "tool1",
      toolName: "bash",
      result: { content: [{ type: "text", text: "/project" }] },
    },
  });
  expect(screen.getByText("已完成")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(s.bridge.send).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "abort" }),
  );
  s.receive({ kind: "rpc", record: { type: "agent_end" } });
  fireEvent.click(screen.getByRole("button", { name: "关闭会话" }));
  expect(s.props.onClose).toHaveBeenCalledOnce();
  await s.sessions.close("/a");
});
it("Pi 工作时用 Enter 或按钮发送补充消息，仍可停止生成", async () => {
  const s = setup();
  const input = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(input, { target: { value: "检查项目" } });
  fireEvent.keyDown(input, { key: "Enter" });
  s.receive({ kind: "rpc", record: { type: "agent_start" } });
  s.receive({
    kind: "rpc",
    record: {
      type: "message_start",
      message: { role: "user", content: "检查项目", timestamp: 100 },
    },
  });
  fireEvent.change(input, { target: { value: "先检查测试" } });
  const commands = () =>
    vi.mocked(s.bridge.send).mock.calls.map(([, command]) => command);
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(commands().some(({ type }) => type === "steer")).toBe(false);
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Enter" });
  const steering = commands().filter(({ type }) => type === "steer");
  expect(steering).toEqual([
    { type: "steer", id: expect.any(String), message: "先检查测试" },
  ]);
  expect(input.value).toBe("先检查测试");
  expect(screen.queryByText("先检查测试", { selector: "p" })).toBeNull();
  fireEvent.change(input, { target: { value: "再汇总结果" } });
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      id: steering[0].id,
      command: "steer",
      success: true,
    },
  });
  expect(input.value).toBe("再汇总结果");
  const message = { role: "user", content: "先检查测试", timestamp: 123 };
  for (const type of ["message_start", "message_end"])
    s.receive({ kind: "rpc", record: { type, message } });
  expect(screen.getAllByText("先检查测试")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "发送补充消息" }));
  expect(commands().at(-1)).toMatchObject({
    type: "steer",
    message: "再汇总结果",
  });
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      id: commands().at(-1)?.id,
      command: "steer",
      success: true,
    },
  });
  expect(input.value).toBe("");
  expect(commands().filter(({ type }) => type === "prompt")).toHaveLength(1);
  expect(screen.getByText("检查项目")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(commands().some(({ type }) => type === "abort")).toBe(true);
  await s.sessions.close("/a");
});
it("补充消息被 Pi 拒绝时保留草稿，不把当前对话标为断开", async () => {
  const s = setup();
  const input = screen.getByRole<HTMLTextAreaElement>("textbox");
  s.receive({ kind: "rpc", record: { type: "agent_start" } });
  fireEvent.change(input, { target: { value: "补充要求" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const send = vi.mocked(s.bridge.send);
  const command = send.mock.lastCall?.[1];
  expect(command?.type).toBe("steer");
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      id: command?.id,
      command: "steer",
      success: false,
      error: "Pi 已空闲",
    },
  });
  expect(screen.getByRole("alert").textContent).toContain("Pi 已空闲");
  expect(input.value).toBe("补充要求");
  expect(screen.queryByRole("button", { name: "重新连接" })).toBeNull();
  expect(
    send.mock.calls.filter(([, command]) => command.type === "steer"),
  ).toHaveLength(1);
  s.receive({ kind: "rpc", record: { type: "agent_end" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(send.mock.lastCall?.[1]).toMatchObject({
    type: "prompt",
    message: "补充要求",
  });
  await s.sessions.close("/a");
});
it("补充消息响应超时后不自动重发，迟到响应不清除草稿", async () => {
  vi.useFakeTimers();
  const s = setup();
  try {
    s.receive({
      kind: "rpc",
      record: {
        type: "response",
        command: "get_available_models",
        success: true,
      },
    });
    s.receive({ kind: "rpc", record: { type: "agent_start" } });
    const input = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(input, { target: { value: "等待确认的补充消息" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const send = vi.mocked(s.bridge.send);
    const command = send.mock.lastCall?.[1];
    expect(command?.type).toBe("steer");
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByRole("alert").textContent).toContain("接收状态未确认");
    s.receive({
      kind: "rpc",
      record: {
        type: "response",
        id: command?.id,
        command: "steer",
        success: true,
      },
    });
    expect(input.value).toBe("等待确认的补充消息");
    expect(s.sessions.get("/a")).toMatchObject({ status: "ready", busy: true });
    expect(
      send.mock.calls.filter(([, command]) => command.type === "steer"),
    ).toHaveLength(1);
  } finally {
    await s.sessions.close("/a");
    vi.useRealTimers();
  }
});
it("切换可见性不重启对话，退出可重新连接并保留草稿", async () => {
  const s = setup();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "保留草稿" },
  });
  s.rerender(<ChatPane {...s.props} active={false} />);
  s.rerender(<ChatPane {...s.props} />);
  expect(s.bridge.start).toHaveBeenCalledOnce();
  s.receive({ kind: "exited", code: 2 });
  expect(screen.getByRole("alert").textContent).toContain("2");
  fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
  await waitFor(() => expect(s.bridge.start).toHaveBeenCalledTimes(2));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "保留草稿",
  );
  await s.sessions.close("/a");
});
it("扩展确认必须显式点击，支持选择与文本回应", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      id: "q",
      method: "confirm",
      title: "允许执行吗",
      message: "这是扩展请求",
    },
  });
  expect(screen.getByRole("group", { name: "允许执行吗" })).toBeDefined();
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "extension_ui_response" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
  await waitFor(() =>
    expect(s.bridge.send).toHaveBeenCalledWith(expect.any(String), {
      type: "extension_ui_response",
      id: "q",
      confirmed: false,
    }),
  );
  s.receive({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      id: "pick",
      method: "select",
      title: "选择",
      options: ["甲", "乙"],
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "乙" }));
  await waitFor(() =>
    expect(s.bridge.send).toHaveBeenCalledWith(expect.any(String), {
      type: "extension_ui_response",
      id: "pick",
      value: "乙",
    }),
  );
  s.receive({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      id: "input",
      method: "input",
      title: "输入",
      placeholder: "名称",
    },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "扩展输入" }), {
    target: { value: "中文" },
  });
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() =>
    expect(s.bridge.send).toHaveBeenCalledWith(expect.any(String), {
      type: "extension_ui_response",
      id: "input",
      value: "中文",
    }),
  );
  await s.sessions.close("/a");
});
it("Markdown 不执行 HTML 或加载远程图片，代码可以复制", async () => {
  render(
    <Markdown
      path="/a"
      onError={vi.fn()}
      text={
        "<script>alert(1)</script>\n\n![外部](https://example.com/x.png)\n\n[网站](https://example.com)\n\n```js\nconst x = 1;\n```"
      }
    />,
  );
  expect(document.querySelector("script")).toBeNull();
  expect(document.querySelector("img")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "网站" }));
  expect(mocks.open).toHaveBeenCalledWith("https://example.com", "/a");
  fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
  await waitFor(() =>
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      "const x = 1;\n",
    ),
  );
});
it("编辑器类型请求可取消，不隐式允许", async () => {
  const respond = vi.fn(async () => {});
  render(
    <ExtensionRequest
      request={{
        id: "e",
        method: "editor",
        title: "编辑",
        message: "",
        value: "原文",
        options: [],
        placeholder: "",
      }}
      onRespond={respond}
    />,
  );
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "新文本" },
  });
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() =>
    expect(respond).toHaveBeenCalledWith({ value: "新文本" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "取消请求" }));
  await waitFor(() =>
    expect(respond).toHaveBeenCalledWith({ cancelled: true }),
  );
});
it("思考与工具无需展开即逐项实时展示，增量更新保留原条目", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: { type: "message_start", message: { role: "assistant" } },
  });
  s.receive({
    kind: "rpc",
    record: {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "先查看项目配置" },
          { type: "toolCall", id: "t", name: "read" },
        ],
      },
    },
  });
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_start",
      toolCallId: "t",
      toolName: "read",
      args: { path: "Cargo.toml" },
    },
  });
  expect(screen.getByText("读取文件")).toBeDefined();
  const toolEntry = screen.getByRole("article", {
    name: "读取文件 Cargo.toml",
  });
  expect(screen.getByText("先查看项目配置")).toBeDefined();
  expect(screen.queryByText("输入")).toBeNull();
  expect(screen.queryByText("等待工具输出…")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /展开工具详情/ }));
  expect(screen.getByText("输入")).toBeDefined();
  expect(screen.getByText("等待工具输出…")).toBeDefined();
  expect(
    screen.queryByRole("button", { name: /展开执行记录|收起执行记录/ }),
  ).toBeNull();
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_update",
      toolCallId: "t",
      partialResult: { content: [{ type: "text", text: "读取中" }] },
    },
  });
  expect(await screen.findByText("读取中")).toBeDefined();
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_end",
      toolCallId: "t",
      toolName: "read",
      result: { content: [{ type: "text", text: "配置文件内容" }] },
    },
  });
  expect(screen.getByText("配置文件内容")).toBeDefined();
  expect(screen.getByRole("article", { name: "读取文件 Cargo.toml" })).toBe(
    toolEntry,
  );
  expect(screen.getByText("先查看项目配置")).toBeDefined();
  expect(screen.queryByText("Pi 返回的思考内容")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /收起工具详情/ }));
  expect(screen.queryByText("配置文件内容")).toBeNull();
  await s.sessions.close("/a");
});
it("整轮完成后只在最终回答下显示复制回答，保留中间正文", async () => {
  const s = setup();
  for (const content of [
    "我会先检查配置",
    "检查完成，继续修改",
    "最终完成说明",
  ]) {
    s.receive({
      kind: "rpc",
      record: { type: "message_start", message: { role: "assistant" } },
    });
    s.receive({
      kind: "rpc",
      record: {
        type: "message_end",
        message: { role: "assistant", content, stopReason: "stop" },
      },
    });
  }
  expect(screen.queryByRole("button", { name: "复制回答" })).toBeNull();
  s.receive({ kind: "rpc", record: { type: "agent_settled" } });
  expect(screen.getByText("我会先检查配置")).toBeDefined();
  expect(screen.getByText("检查完成，继续修改")).toBeDefined();
  expect(screen.getAllByRole("button", { name: "复制回答" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "复制回答" }));
  await waitFor(() =>
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("最终完成说明"),
  );
  await s.sessions.close("/a");
});
it("最终回答可复制，代码有语言标题和安全的语法高亮", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "完成。\n\n```ts\nconst result = 1;\n```" },
        ],
        stopReason: "stop",
      },
    },
  });
  expect(screen.getByText("ts")).toBeDefined();
  await waitFor(() =>
    expect(document.querySelector(".hljs-keyword")).not.toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "复制回答" })).toBeNull();
  expect(screen.queryByRole("button", { name: "复制代码" })).toBeNull();
  s.receive({ kind: "rpc", record: { type: "agent_end" } });
  expect(screen.queryByRole("button", { name: "复制回答" })).toBeNull();
  s.receive({ kind: "rpc", record: { type: "agent_settled" } });
  expect(screen.getByRole("button", { name: "复制代码" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "复制回答" }));
  await waitFor(() =>
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      "完成。\n\n```ts\nconst result = 1;\n```",
    ),
  );
  await s.sessions.close("/a");
});
it("阅读旧执行记录时保留阅读位置，流式更新不把用户拉回底部", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_start",
      toolCallId: "t",
      toolName: "bash",
      args: { command: "test" },
    },
  });
  const viewport = s.container.querySelector(".chat-viewport") as HTMLElement;
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 400,
  });
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: 100,
  });
  viewport.scrollTop = 120;
  fireEvent.scroll(viewport);
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 600,
  });
  await screen.findByRole("button", { name: "回到最新消息" });
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_update",
      toolCallId: "t",
      partialResult: { content: [{ type: "text", text: "进行中" }] },
    },
  });
  expect(viewport.scrollTop).toBe(120);
  fireEvent.click(screen.getByRole("button", { name: "回到最新消息" }));
  expect(viewport.scrollTop).toBe(600);
  await s.sessions.close("/a");
});
it("输入框上方同一行左侧显示项目、右侧显示额度，不显示快捷键说明", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      method: "setStatus",
      statusText: "Codex 周 85%",
    },
  });
  const context = screen.getByRole("group", { name: "当前项目与状态" });
  const project = screen.getByTitle("/a");
  const status = within(context).getByRole("status");
  const form = screen.getByRole("form", { name: "消息输入区" });
  expect(context.firstElementChild).toBe(project);
  expect(context.lastElementChild).toBe(status);
  expect(status.textContent).toBe("Codex 周 85%");
  expect(context.nextElementSibling).toBe(form);
  expect(s.container.textContent).not.toContain("Enter 发送");
  expect(s.container.textContent).not.toContain("Shift+Enter 换行");
  await s.sessions.close("/a");
});

it("当前会话显示订阅剩余额度和重置时间，不覆盖 Pi 的工作提示", () => {
  const s = setup(
    () => ({
      isStreaming: false,
      model: { provider: "openai-codex", id: "fixture" },
    }),
    "quota",
  );
  const context = screen.getByRole("group", { name: "当前项目与状态" });
  const status = "Codex 5小时[75% - 2小时] 周[51% - 周五 09:00]";
  s.receive({
    kind: "quotaStatus",
    text: status.replace("75%", "\x1b[33m75%\x1b[39m"),
  });
  expect(within(context).getByText(status)).toBeDefined();
  s.receive({ kind: "rpc", record: { type: "auto_compaction_start" } });
  expect(within(context).getByText(status)).toBeDefined();
  expect(within(context).getByRole("status").textContent).toContain(
    "整理上下文",
  );
  s.receive({ kind: "quotaStatus", text: null });
  expect(within(context).queryByText(status)).toBeNull();
});

it("切换供应商后不显示迟到的 Codex 额度", () => {
  let provider = "openai-codex";
  const s = setup(
    () => ({ isStreaming: false, model: { provider, id: "fixture" } }),
    "quota",
  );
  const text = "Codex 5小时[75% - 2小时]";
  s.receive({ kind: "quotaStatus", text });
  expect(screen.getByText(text)).toBeDefined();
  provider = "anthropic";
  act(() => s.sessions.resync(JSON.stringify(["/a", "quota"])));
  expect(screen.queryByText(text)).toBeNull();
  const late = "Codex 5小时[74% - 2小时]";
  s.receive({ kind: "quotaStatus", text: late });
  expect(screen.queryByText(late)).toBeNull();
});

it("Git 胶囊用方括号显示冲突和上游，用圆括号显示变更", async () => {
  mocks.git.mockResolvedValue({
    kind: "worktree",
    head: { kind: "branch", name: "feature/chat", unborn: false },
    upstream: {
      kind: "tracked",
      name: "origin/feature/chat",
      ahead: 2,
      behind: 1,
    },
    changes: { total: 4, staged: 2, unstaged: 1, untracked: 1, conflicts: 1 },
  });
  const s = setup();
  const summary = await screen.findByText("feature/chat");
  const git = summary.closest("[tabindex]") as HTMLElement;
  expect(screen.getByTitle("/a").nextElementSibling).toContain(git);
  expect(git.textContent).toContain("[!1↑2↓1](Δ4)");
  act(() => git.focus());
  expect(screen.getByRole("tooltip").textContent).toContain(
    "Staged 2 · Unstaged 1 · Untracked 1",
  );
  expect(mocks.git).toHaveBeenCalledWith("/a");
  await s.sessions.close("/a");
});

it("窗口聚焦重新查询 Git，失败不影响输入", async () => {
  const s = setup();
  expect(await screen.findByText("No Git repo")).toBeDefined();
  mocks.git.mockRejectedValueOnce(new Error("git failed"));
  fireEvent.focus(window);
  expect(await screen.findByText("Git status unavailable")).toBeDefined();
  expect(
    screen.getByRole("textbox", { name: "发送给 Pi 的消息" }),
  ).toBeDefined();
  await s.sessions.close("/a");
});

it("切走后忽略旧项目的 Git 查询，回到原项目重新查询", async () => {
  let resolveOld!: (value: { kind: "noRepo" }) => void;
  mocks.git.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveOld = resolve;
    }),
  );
  const s = setup();
  s.rerender(<ChatPane {...s.props} active={false} />);
  await act(async () => resolveOld({ kind: "noRepo" }));
  expect(screen.queryByText("No Git repo")).toBeNull();
  mocks.git.mockResolvedValueOnce({
    kind: "worktree",
    head: { kind: "detached", commit: "a5826e3" },
    upstream: { kind: "none" },
    changes: { total: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0 },
  });
  s.rerender(<ChatPane {...s.props} />);
  const detached = await screen.findByText("Detached HEAD");
  expect(detached.classList.contains("text-error")).toBe(true);
  expect(screen.getByText("a5826e3")).toBeDefined();
  expect(detached.closest("[tabindex]")?.textContent).toContain("(✓)");
  expect(mocks.git).toHaveBeenCalledTimes(2);
  await s.sessions.close("/a");
});

it("Pi 完成一轮工作时更新 Git 状态", async () => {
  const s = setup();
  await screen.findByText("No Git repo");
  act(() => {
    s.receive({ kind: "rpc", record: { type: "agent_start" } });
    s.receive({ kind: "rpc", record: { type: "agent_end" } });
  });
  await waitFor(() => expect(mocks.git).toHaveBeenCalledTimes(2));
  await s.sessions.close("/a");
});

it("Git 定时查询仅在当前工作区且窗口有焦点时执行", async () => {
  vi.useFakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  try {
    const s = setup();
    await act(async () => {});
    expect(mocks.git).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(mocks.git).toHaveBeenCalledTimes(1);
    focus.mockReturnValue(true);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(mocks.git).toHaveBeenCalledTimes(2);
    s.rerender(<ChatPane {...s.props} active={false} />);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(mocks.git).toHaveBeenCalledTimes(2);
    await s.sessions.close("/a");
  } finally {
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("额度状态在页面显示为可读纯文本，而不是终端颜色码", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      method: "setStatus",
      statusText:
        "Codex 5小时[\x1b[38;5;3m75%\x1b[39m - \x1b[38;5;5m51小时12分\x1b[39m] 周[-- - --]",
    },
  });
  expect(
    screen.getByText("Codex 5小时[75% - 51小时12分] 周[-- - --]"),
  ).toBeDefined();
  expect(s.container.textContent).not.toContain("[38;5;");
  await s.sessions.close("/a");
});

it("主对话区等待历史完成但不显示列表加载动画", async () => {
  let receive!: (event: ChatEvent) => void;
  const commands: Record<string, unknown>[] = [];
  const sessions = new ChatSessions(
    {
      start: async (_id, _path, callback) => {
        receive = callback;
      },
      send: async (_id, command) => {
        commands.push(command);
      },
      stop: async () => {},
    },
    () => {},
  );
  const view = render(
    <ChatPane
      projectName="测试项目"
      path="/loading"
      active
      sessions={sessions}
      onClose={() => {}}
      onError={() => {}}
    />,
  );
  expect(screen.queryByRole("status", { name: "加载历史对话" })).toBeNull();
  expect(screen.queryByText("连接异常")).toBeNull();
  expect(screen.queryByText("要在测试项目中构建什么？")).toBeNull();
  act(() => receive({ kind: "started" }));
  const reply = (type: string, data: unknown) =>
    act(() =>
      receive({
        kind: "rpc",
        record: {
          type: "response",
          command: type,
          id: commands.find((c) => c.type === type)!.id,
          success: true,
          data,
        },
      }),
    );
  reply("get_state", { isStreaming: false });
  expect(screen.queryByRole("status", { name: "加载历史对话" })).toBeNull();
  reply("get_messages", { messages: [] });
  expect(screen.queryByRole("status", { name: "加载历史对话" })).toBeNull();
  expect(screen.getByText("要在测试项目中构建什么？")).toBeDefined();
  view.unmount();
  await sessions.close("/loading");
});

it("真实加载失败结束动画并保留重新连接入口", async () => {
  const sessions = new ChatSessions(
    {
      start: async () => {
        throw new Error("历史读取失败");
      },
      send: async () => {},
      stop: async () => {},
    },
    () => {},
  );
  render(
    <ChatPane
      projectName="测试项目"
      path="/failed"
      active
      sessions={sessions}
      onClose={() => {}}
      onError={() => {}}
    />,
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "历史读取失败",
  );
  expect(screen.queryByRole("status", { name: "加载历史对话" })).toBeNull();
  expect(screen.queryByText("要在测试项目中构建什么？")).toBeNull();
  expect(screen.getByRole("button", { name: "重新连接" })).toBeDefined();
});

it("切换历史会话不在主区域显示列表加载动画", async () => {
  const s = setup();
  let finish!: (value: import("../../lib/chat").SessionSnapshot) => void;
  s.bridge.change = vi.fn(
    () =>
      new Promise<import("../../lib/chat").SessionSnapshot>((resolve) => {
        finish = resolve;
      }),
  );
  let changing!: Promise<void>;
  act(() => {
    changing = s.sessions.changeSession("/a", "target", false);
  });
  expect(screen.queryByRole("status", { name: "加载历史对话" })).toBeNull();
  expect(screen.queryByText("要在测试项目中构建什么？")).toBeNull();
  await act(async () => {
    finish({
      cancelled: false,
      state: { sessionId: "target" },
      messages: [{ role: "user", content: "恢复的历史正文" }],
    });
    await changing;
  });
  expect(screen.queryByRole("status", { name: "加载历史对话" })).toBeNull();
  expect(screen.getByText("恢复的历史正文")).toBeDefined();
});

it("空对话欢迎文案使用项目名称并随项目名称更新", () => {
  const s = setup();
  const greeting = screen.getByText("要在测试项目中构建什么？");
  expect(greeting).toBeDefined();
  expect(greeting.parentElement?.querySelector("svg")).toBeNull();
  expect(screen.queryByText(/Pi 在当前项目中运行/)).toBeNull();
  s.rerender(<ChatPane {...s.props} projectName="新项目名称" />);
  expect(screen.getByText("要在新项目名称中构建什么？")).toBeDefined();
});

it("当前轮消息和工具复制等待 agent_settled，下一轮不隐藏已完成轮次", async () => {
  const s = setup();
  s.receive({ kind: "rpc", record: { type: "agent_start" } });
  s.receive({
    kind: "rpc",
    record: {
      type: "message_start",
      message: { role: "user", content: "检查项目", timestamp: 1 },
    },
  });
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_end",
      toolCallId: "copy-tool",
      toolName: "read",
      result: { content: [{ type: "text", text: "工具结果" }] },
    },
  });
  expect(screen.queryByRole("button", { name: "复制消息" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /展开工具详情/ }));
  expect(screen.queryByRole("button", { name: "复制工具输出" })).toBeNull();
  s.receive({
    kind: "rpc",
    record: {
      type: "message_end",
      message: { role: "assistant", content: "已完成检查", stopReason: "stop" },
    },
  });
  s.receive({ kind: "rpc", record: { type: "agent_end" } });
  expect(screen.queryByRole("button", { name: "复制消息" })).toBeNull();
  s.receive({ kind: "rpc", record: { type: "agent_settled" } });
  expect(screen.getByRole("button", { name: "复制消息" })).toBeDefined();
  expect(screen.getByRole("button", { name: "复制工具输出" })).toBeDefined();
  s.receive({ kind: "rpc", record: { type: "agent_start" } });
  s.receive({
    kind: "rpc",
    record: {
      type: "message_start",
      message: { role: "user", content: "继续检查", timestamp: 2 },
    },
  });
  expect(screen.getAllByRole("button", { name: "复制消息" })).toHaveLength(1);
  s.receive({
    kind: "rpc",
    record: {
      type: "message_end",
      message: { role: "assistant", content: "第二轮完成", stopReason: "stop" },
    },
  });
  s.receive({ kind: "rpc", record: { type: "agent_settled" } });
  expect(screen.getAllByRole("button", { name: "复制消息" })).toHaveLength(2);
  await s.sessions.close("/a");
});

it.each(["aborted", "error", "toolUse", "length", undefined])(
  "未完成轮次即使 settled 也不能复制：%s",
  async (stopReason) => {
    const s = setup();
    s.receive({
      kind: "rpc",
      record: {
        type: "message_end",
        message: { role: "assistant", content: "未完成内容", stopReason },
      },
    });
    s.receive({ kind: "rpc", record: { type: "agent_settled" } });
    expect(screen.queryByRole("button", { name: "复制回答" })).toBeNull();
    await s.sessions.close("/a");
  },
);
it("恢复历史仅已完成轮次可复制，缺少完成信息不默认放行", async () => {
  const s = setup();
  s.bridge.change = vi.fn(async () => ({
    cancelled: false,
    state: { sessionId: "history" },
    messages: [
      { role: "user", content: "历史问题一" },
      { role: "assistant", content: "历史完成回答", stopReason: "stop" },
      { role: "user", content: "历史问题二" },
      { role: "assistant", content: "历史中断回答", stopReason: "aborted" },
      { role: "user", content: "历史问题三" },
      { role: "assistant", content: "未确认的历史回答" },
    ],
  }));
  await act(async () => {
    await s.sessions.changeSession("/a", "history", false);
  });
  expect(screen.getAllByRole("button", { name: "复制回答" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "复制消息" })).toHaveLength(1);
  await s.sessions.close("/a");
});

it("编辑文件展开时逐段预览替换，完成后改用 RPC 返回的实际差异", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_start",
      toolCallId: "e",
      toolName: "edit",
      args: {
        path: "demo.ts",
        edits: [
          { oldText: "a\nb", newText: "a\nc" },
          { oldText: "", newText: "d" },
        ],
      },
    },
  });
  expect(screen.queryByRole("group", { name: "编辑差异" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: /展开工具详情：编辑文件/ }),
  );
  expect(screen.getByRole("columnheader", { name: "old" })).toBeDefined();
  expect(screen.getByRole("columnheader", { name: "new" })).toBeDefined();
  expect(screen.getByText("b").closest("tr")).toBe(
    screen.getByText("c").closest("tr"),
  );
  expect(screen.getByText("d")).toBeDefined();
  expect(screen.getByText("+2")).toBeDefined();
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_end",
      toolCallId: "e",
      toolName: "edit",
      result: {
        details: { diff: "-12 b\n+12 c" },
        content: [{ type: "text", text: "编辑成功" }],
      },
    },
  });
  expect(screen.getAllByText("12")).toHaveLength(2);
  expect(screen.getByText("b").closest("tr")).toBe(
    screen.getByText("c").closest("tr"),
  );
  expect(screen.queryByText("d")).toBeNull();
  expect(screen.getByText("编辑成功")).toBeDefined();
  await s.sessions.close("/a");
});

it("读取图片保留可折叠的工具标题，默认直接展示图片，不显示参数或伴随文本", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_start",
      toolCallId: "pic",
      toolName: "read",
      args: { path: "assets/示例.png" },
    },
  });
  s.receive({
    kind: "rpc",
    record: {
      type: "tool_execution_end",
      toolCallId: "pic",
      toolName: "read",
      result: {
        content: [
          { type: "text", text: "说明" },
          { type: "image", mimeType: "image/png", data: "unused" },
        ],
      },
    },
  });
  expect(
    await screen.findByRole("img", { name: "assets/示例.png" }),
  ).toHaveProperty("src", "data:image/png;base64,fixture");
  expect(mocks.preview).toHaveBeenCalledWith("/a", "assets/示例.png");
  expect(screen.queryByText("说明")).toBeNull();
  const heading = screen.getByRole("button", {
    name: /收起工具详情：读取文件 assets\/示例.png/,
  });
  expect(heading.textContent).toContain("已完成");
  fireEvent.click(heading);
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(heading);
  expect(
    await screen.findByRole("img", { name: "assets/示例.png" }),
  ).toBeDefined();
  expect(screen.queryByText("输入")).toBeNull();
  expect(screen.queryByText("输出")).toBeNull();
  await s.sessions.close("/a");
});
it("模型切换等待 Pi 回执，成功后才进入强度步骤且不重启", async () => {
  const s = setup();
  const a = { provider: "one", id: "same", name: "模型 A" };
  const b = { provider: "two", id: "same", name: "模型 B" };
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_available_models",
      success: true,
      data: { models: [a, b] },
    },
  });
  const trigger = screen.getByRole("button", {
    name: "对话模型",
  }) as HTMLButtonElement;
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("option", { name: "模型 B" }));
  await waitFor(() =>
    expect(s.bridge.send).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        type: "set_model",
        provider: "two",
        modelId: "same",
      }),
    ),
  );
  expect(trigger.disabled).toBe(true);
  expect(screen.getByText("切换中…")).toBeTruthy();
  expect(trigger.textContent).not.toContain("模型 B");
  expect(screen.queryByRole("dialog", { name: "推理强度" })).toBeNull();
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "get_available_thinking_levels" }),
  );
  s.receive({
    kind: "rpc",
    record: { type: "response", command: "set_model", success: true, data: b },
  });
  expect(screen.getByRole("dialog", { name: "推理强度" })).toBeTruthy();
  expect(screen.queryByRole("listbox", { name: "可用模型" })).toBeNull();
  expect(s.bridge.send).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "get_available_thinking_levels" }),
  );
  expect(trigger.textContent).toContain("模型 B");
  expect(trigger.disabled).toBe(false);
  expect(s.bridge.start).toHaveBeenCalledOnce();
  expect(s.bridge.stop).not.toHaveBeenCalled();
  await act(async () => {
    await s.sessions.close("/a");
  });
});

it("首轮结束后可选择当前模型并预选强度，完成后才向 Pi 提交", async () => {
  const state = {
    isStreaming: false,
    model: { provider: "one", id: "a", name: "模型 A" },
    thinkingLevel: "low",
  };
  const s = setup(() => state, "saved");
  const trigger = screen.getByRole<HTMLButtonElement>("button", {
    name: "对话模型",
  });
  s.receive({ kind: "rpc", record: { type: "agent_start" } });
  expect(trigger.disabled).toBe(true);
  s.receive({ kind: "rpc", record: { type: "agent_end" } });
  expect(trigger.disabled).toBe(false);
  fireEvent.click(trigger);
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_available_models",
      success: true,
      data: { models: [state.model] },
    },
  });
  expect(screen.queryByRole("slider", { name: "推理强度" })).toBeNull();
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "get_available_thinking_levels" }),
  );
  fireEvent.click(screen.getByRole("option", { name: "模型 A" }));
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "set_model" }),
  );
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_available_thinking_levels",
      success: true,
      data: { levels: ["low", "high"] },
    },
  });
  const slider = screen.getByRole<HTMLInputElement>("slider", {
    name: "推理强度",
  });
  expect(slider.getAttribute("aria-valuetext")).toBe("低");
  expect(slider.max).toBe("1");
  fireEvent.change(slider, { target: { value: "1" } });
  expect(slider.getAttribute("aria-valuetext")).toBe("高");
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "set_thinking_level" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "完成" }));
  expect(s.bridge.send).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "set_thinking_level", level: "high" }),
  );
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "发送给 Pi 的消息",
  });
  fireEvent.change(input, { target: { value: "保留的草稿" } });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "发送" }).disabled,
  ).toBe(true);
  expect(input.value).toBe("保留的草稿");
  state.thinkingLevel = "high";
  s.receive({
    kind: "rpc",
    record: { type: "response", command: "set_thinking_level", success: true },
  });
  expect(trigger.textContent).toBe("模型 A · 高");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "发送" }).disabled,
  ).toBe(false);
  await act(() => s.sessions.close('["/a","saved"]'));
});

it("Pi 拒绝切换模型时留在模型列表，不查询错误模型的推理强度", async () => {
  const s = setup();
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_available_models",
      success: true,
      data: { models: [{ provider: "one", id: "b", name: "模型 B" }] },
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "对话模型" }));
  fireEvent.click(screen.getByRole("option", { name: "模型 B" }));
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      command: "set_model",
      success: false,
      error: "模型已不可用",
    },
  });
  expect(screen.getByRole("alert").textContent).toContain("模型已不可用");
  expect(screen.getByRole("option", { name: "模型 B" })).toBeTruthy();
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "get_available_thinking_levels" }),
  );
  await act(() => s.sessions.close("/a"));
});

it("休眠会话可从模型入口恢复并加载选择项，不发消息", async () => {
  const s = setup(undefined, "saved");
  s.receive({ kind: "sleeping" });
  const trigger = screen.getByRole<HTMLButtonElement>("button", {
    name: "对话模型",
  });
  expect(trigger.disabled).toBe(false);
  fireEvent.click(trigger);
  s.receive({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_available_models",
      success: true,
      data: { models: [{ provider: "one", id: "a", name: "模型 A" }] },
    },
  });
  expect(screen.getByRole("option", { name: "模型 A" })).toBeTruthy();
  expect(s.bridge.start).toHaveBeenCalledTimes(2);
  expect(s.bridge.send).not.toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "prompt" }),
  );
  await act(() => s.sessions.close('["/a","saved"]'));
});

it("粘贴图片显示缩略图，单独发送图片时 RPC 只收到真实路径", async () => {
  const { bridge } = setup();
  const input = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  const file = new File(["fixture"], "截图.png", { type: "image/png" });
  fireEvent.paste(input, {
    clipboardData: { files: [file], getData: () => "" },
  });
  const preview = await screen.findByRole("img", { name: "截图.png" });
  expect(preview.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  expect(bridge.saveImage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() =>
    expect(bridge.send).toHaveBeenCalledWith(expect.any(String), {
      type: "prompt",
      message: "/本地附件/截图 1.png",
      id: expect.any(String),
    }),
  );
  expect(bridge.saveImage).toHaveBeenCalledWith(file);
  expect(screen.queryByRole("img", { name: "截图.png" })).toBeNull();
});

it("移除图片不会写文件，也不改变文字草稿", async () => {
  const { bridge } = setup();
  const input = screen.getByRole("textbox", {
    name: "发送给 Pi 的消息",
  }) as HTMLTextAreaElement;
  const file = new File(["fixture"], "截图.png", { type: "image/png" });
  fireEvent.change(input, { target: { value: "检查项目" } });
  fireEvent.paste(input, {
    clipboardData: { files: [file], getData: () => "" },
  });
  await screen.findByRole("img", { name: "截图.png" });
  fireEvent.click(screen.getByRole("button", { name: "移除 截图.png" }));
  expect(screen.queryByRole("img", { name: "截图.png" })).toBeNull();
  expect(input.value).toBe("检查项目");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(bridge.saveImage).not.toHaveBeenCalled();
  expect(bridge.send).toHaveBeenCalledWith(expect.any(String), {
    type: "prompt",
    id: expect.any(String),
    message: "检查项目",
  });
});

it("保存失败时保留文字和缩略图，重试后 steer 仅发送文字和绝对路径", async () => {
  const { bridge, receive } = setup();
  vi.mocked(bridge.saveImage!).mockRejectedValueOnce(new Error("磁盘空间不足"));
  receive({ kind: "rpc", record: { type: "agent_start" } });
  const input = screen.getByRole("textbox", {
    name: "发送给 Pi 的消息",
  }) as HTMLTextAreaElement;
  const file = new File(["fixture"], "截图.png", { type: "image/png" });
  fireEvent.change(input, { target: { value: "参考截图" } });
  fireEvent.paste(input, {
    clipboardData: { files: [file], getData: () => "" },
  });
  fireEvent.keyDown(input, { key: "Enter" });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "磁盘空间不足",
  );
  expect(input.value).toBe("参考截图");
  expect(await screen.findByRole("img", { name: "截图.png" })).toBeTruthy();
  expect(
    vi.mocked(bridge.send).mock.calls.some(([, cmd]) => cmd.type === "steer"),
  ).toBe(false);

  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(bridge.send).toHaveBeenCalledWith(expect.any(String), {
      type: "steer",
      id: expect.any(String),
      message: "参考截图\n\n/本地附件/截图 1.png",
    }),
  );
  const command = vi
    .mocked(bridge.send)
    .mock.calls.find(([, cmd]) => cmd.type === "steer")?.[1];
  fireEvent.change(input, { target: { value: "下一条补充" } });
  receive({
    kind: "rpc",
    record: { type: "response", id: command?.id, success: true },
  });
  expect(input.value).toBe("下一条补充");
  expect(screen.queryByRole("img", { name: "截图.png" })).toBeNull();
});

it("异步保存期间移除图片不会把迟到的文件路径发给 Pi", async () => {
  const { bridge } = setup();
  let complete!: (path: string) => void;
  vi.mocked(bridge.saveImage!).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const input = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  const file = new File(["fixture"], "截图.png", { type: "image/png" });
  fireEvent.paste(input, {
    clipboardData: { files: [file], getData: () => "" },
  });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "移除 截图.png" }));
  await act(async () => complete("/不应发送.png"));
  expect(
    vi.mocked(bridge.send).mock.calls.some(([, cmd]) => cmd.type === "prompt"),
  ).toBe(false);
});
