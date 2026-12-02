import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ChatSessions, type ChatBridge, type ChatEvent } from "../../lib/chat";
import { ChatPane } from "./pane";
import { ExtensionRequest } from "./extension-request";
import { Markdown } from "./markdown";
const mocks = vi.hoisted(() => ({ open: vi.fn(async () => {}) }));
vi.mock("../../lib/bridge", () => ({ openLink: mocks.open }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  });
});
function setup() {
  let receive!: (event: ChatEvent) => void;
  const bridge: ChatBridge = {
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
            data: { isStreaming: false },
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
            data: { messages: [] },
          },
        });
    }),
    stop: vi.fn(async () => {}),
  };
  const sessions = new ChatSessions(bridge, vi.fn());
  const props = {
    path: "/a",
    projectName: "测试项目",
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
  fireEvent.click(screen.getByRole("button", { name: "关闭对话并返回首页" }));
  expect(s.props.onClose).toHaveBeenCalledOnce();
  await s.sessions.close("/a");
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
it("执行记录聚合思考与工具，展开状态不随增量更新重置", async () => {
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
  fireEvent.click(screen.getByRole("button", { name: /展开执行记录/ }));
  expect(screen.getByText("读取文件")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: /读取文件 Cargo.toml/ }));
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
  expect(
    screen
      .getByRole("button", { name: /收起执行记录/ })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: /思考过程/ }));
  expect(screen.getByText("先查看项目配置")).toBeDefined();
  expect(screen.queryByText("Pi 返回的思考内容")).toBeNull();
  expect(screen.getByText("输出")).toBeDefined();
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
it("展开执行详情时保留阅读位置，流式更新不把用户拉回底部", async () => {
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
  viewport.scrollTop = 300;
  fireEvent.scroll(viewport);
  fireEvent.click(screen.getByRole("button", { name: /展开执行记录/ }));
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
  expect(viewport.scrollTop).toBe(300);
  fireEvent.click(screen.getByRole("button", { name: "回到最新消息" }));
  expect(viewport.scrollTop).toBe(600);
  await s.sessions.close("/a");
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
  fireEvent.click(screen.getByRole("button", { name: /展开执行记录/ }));
  fireEvent.click(screen.getByRole("button", { name: /读取文件/ }));
  expect(screen.queryByRole("button", { name: "复制消息" })).toBeNull();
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
