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
      },
    },
  });
  expect(screen.getByText("ts")).toBeDefined();
  await waitFor(() =>
    expect(document.querySelector(".hljs-keyword")).not.toBeNull(),
  );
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
