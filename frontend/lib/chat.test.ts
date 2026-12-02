import { expect, it, vi } from "vitest";
import { ChatSessions, type ChatBridge, type ChatEvent } from "./chat";
function setup() {
  const receivers: ((event: ChatEvent) => void)[] = [];
  const bridge: ChatBridge = {
    start: vi.fn(async (_id, _path, receive) => {
      receivers.push(receive);
    }),
    send: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  };
  const changed = vi.fn();
  const sessions = new ChatSessions(bridge, changed);
  return { sessions, bridge, changed, receivers };
}
it("增量按消息更新，工具结束不能提前标记整轮完成", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_messages",
      success: true,
      data: { messages: [] },
    },
  });
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_state",
      success: true,
      data: { isStreaming: false },
    },
  });
  await s.sessions.prompt("/a", "hello");
  for (const record of [
    { type: "agent_start" },
    { type: "message_start", message: { role: "assistant", content: [] } },
    {
      type: "message_update",
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: "你好",
      },
    },
    {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
      args: { command: "pwd" },
    },
    {
      type: "tool_execution_end",
      toolCallId: "t1",
      result: { content: [{ type: "text", text: "/a" }] },
      isError: false,
    },
  ])
    s.receivers[0]({ kind: "rpc", record });
  expect(s.sessions.get("/a")?.busy).toBe(true);
  expect(s.sessions.get("/a")?.items.some((item) => item.text === "你好")).toBe(
    true,
  );
  s.receivers[0]({ kind: "rpc", record: { type: "agent_end" } });
  expect(s.sessions.get("/a")?.busy).toBe(false);
});
it("扩展确认必须由用户回答，关闭后忽略迟到输出", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      id: "q",
      method: "confirm",
      title: "允许吗？",
    },
  });
  expect(s.sessions.get("/a")?.requests).toHaveLength(1);
  await s.sessions.respond("/a", "q", { confirmed: false });
  expect(s.bridge.send).toHaveBeenCalledWith(expect.any(String), {
    type: "extension_ui_response",
    id: "q",
    confirmed: false,
  });
  await s.sessions.close("/a");
  s.receivers[0]({ kind: "rpc", record: { type: "agent_start" } });
  expect(s.sessions.get("/a")).toBeUndefined();
});
it("关闭等待启动 IPC，回收失败保留会话且不能启动另一代", async () => {
  const s = setup();
  let resolve!: () => void;
  s.bridge.start = vi.fn(
    () =>
      new Promise<void>((r) => {
        resolve = r;
      }),
  );
  const opening = s.sessions.open("/a");
  const closing = s.sessions.close("/a");
  expect(s.bridge.stop).not.toHaveBeenCalled();
  resolve();
  await opening;
  await closing;
  s.bridge.start = vi.fn(async () => {});
  await s.sessions.open("/a");
  s.bridge.stop = vi.fn(async () => {
    throw new Error("回收超时");
  });
  await expect(s.sessions.close("/a")).rejects.toThrow("回收超时");
  expect(s.sessions.get("/a")).toBeDefined();
});
it("恢复历史合并工具调用与结果，不重复创建工具卡片", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_messages",
      success: true,
      data: {
        messages: [
          { role: "user", content: "旧问题" },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "推理摘要" },
              { type: "text", text: "旧回答" },
              {
                type: "toolCall",
                id: "t",
                name: "read",
                arguments: { path: "a.ts" },
              },
            ],
          },
          {
            role: "toolResult",
            toolCallId: "t",
            toolName: "read",
            content: [{ type: "text", text: "文件内容" }],
            isError: true,
          },
          { role: "custom", content: "不显示的内部消息" },
        ],
      },
    },
  });
  expect(s.sessions.get("/a")?.items).toHaveLength(3);
  expect(s.sessions.get("/a")?.items[2]).toMatchObject({
    role: "tool",
    text: "文件内容",
    toolStatus: "error",
  });
  expect(s.sessions.get("/a")?.items[1].thinking).toBe("推理摘要");
  await s.sessions.close("/a");
});
it("prompt 响应早于用户消息事件时只展示一条用户输入", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  for (const command of ["get_state", "get_messages"])
    s.receivers[0]({
      kind: "rpc",
      record: {
        type: "response",
        command,
        success: true,
        data: { messages: [], isStreaming: false },
      },
    });
  await s.sessions.prompt("/a", "只显示一次");
  s.receivers[0]({
    kind: "rpc",
    record: { type: "response", command: "prompt", success: true },
  });
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "message_start",
      message: {
        role: "user",
        content: "只显示一次",
        timestamp: 123,
      },
    },
  });
  const users = s.sessions
    .get("/a")
    ?.items.filter((item) => item.role === "user");
  expect(users).toHaveLength(1);
  expect(users?.[0]).toMatchObject({
    id: "user:123",
    text: "只显示一次",
    delivery: "sent",
  });
  await s.sessions.close("/a");
});
it("发送拒绝保留失败消息，过期回应及未知 UI 不会被自动批准", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  for (const command of ["get_state", "get_messages"])
    s.receivers[0]({
      kind: "rpc",
      record: {
        type: "response",
        command,
        success: true,
        data: { messages: [], isStreaming: false },
      },
    });
  await s.sessions.prompt("/a", "发送");
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "response",
      command: "prompt",
      success: false,
      error: "认证不可用",
    },
  });
  expect(s.sessions.get("/a")?.error).toBe("认证不可用");
  expect(s.sessions.get("/a")?.items[0].delivery).toBe("failed");
  s.receivers[0]({
    kind: "rpc",
    record: { type: "extension_ui_request", method: "custom", id: "custom" },
  });
  expect(s.bridge.send).toHaveBeenCalledWith(expect.any(String), {
    type: "extension_ui_response",
    id: "custom",
    cancelled: true,
  });
  vi.useFakeTimers();
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      method: "input",
      id: "short",
      timeout: 10,
    },
  });
  await vi.advanceTimersByTimeAsync(11);
  expect(s.sessions.get("/a")?.requests).toHaveLength(0);
  vi.useRealTimers();
  await s.sessions.close("/a");
});
it("初始化超时可见；长时间生成不被请求超时错误中断", async () => {
  vi.useFakeTimers();
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  await vi.advanceTimersByTimeAsync(30001);
  expect(s.sessions.get("/a")?.status).toBe("error");
  await s.sessions.close("/a");
  await s.sessions.open("/a");
  s.receivers[1]({ kind: "started" });
  for (const command of ["get_state", "get_messages"])
    s.receivers[1]({
      kind: "rpc",
      record: {
        type: "response",
        command,
        success: true,
        data: { messages: [], isStreaming: false },
      },
    });
  await s.sessions.prompt("/a", "运行较长工具");
  s.receivers[1]({ kind: "rpc", record: { type: "agent_start" } });
  await vi.advanceTimersByTimeAsync(120000);
  expect(s.sessions.get("/a")?.status).toBe("ready");
  expect(s.sessions.get("/a")?.busy).toBe(true);
  await s.sessions.close("/a");
  vi.useRealTimers();
});
it("消息结束用最终文本替换增量，保留思考块并显示重试状态", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  for (const record of [
    { type: "message_start", message: { role: "assistant" } },
    {
      type: "message_update",
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    },
    {
      type: "message_update",
      assistantMessageEvent: {
        type: "thinking_delta",
        contentIndex: 0,
        delta: "推理",
      },
    },
    {
      type: "message_update",
      assistantMessageEvent: {
        type: "thinking_end",
        contentIndex: 0,
        thinking: "推理完成",
      },
    },
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_start", contentIndex: 1 },
    },
    {
      type: "message_update",
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 1,
        delta: "部分",
      },
    },
    {
      type: "message_update",
      assistantMessageEvent: {
        type: "text_end",
        contentIndex: 1,
        content: "最终",
      },
    },
    {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "推理完成" },
          { type: "text", text: "最终" },
        ],
      },
    },
    { type: "auto_retry_start" },
  ])
    s.receivers[0]({ kind: "rpc", record });
  expect(s.sessions.get("/a")?.items[0]).toMatchObject({
    text: "最终",
    thinking: "推理完成",
  });
  expect(s.sessions.get("/a")?.notice).toContain("重试");
  s.receivers[0]({
    kind: "rpc",
    record: { type: "auto_retry_end", success: true },
  });
  expect(s.sessions.get("/a")?.notice).toBeUndefined();
  s.receivers[0]({ kind: "warning", message: "历史无法保存" });
  expect(s.sessions.get("/a")?.notice).toBe("历史无法保存");
  await s.sessions.close("/a");
});
it("仅执行 slash command 的 prompt 成功后重新读取状态，不永久停留在生成中", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  for (const command of ["get_state", "get_messages"])
    s.receivers[0]({
      kind: "rpc",
      record: {
        type: "response",
        command,
        success: true,
        data: { messages: [], isStreaming: false },
      },
    });
  await s.sessions.prompt("/a", "/某个扩展命令");
  s.receivers[0]({
    kind: "rpc",
    record: { type: "response", command: "prompt", success: true },
  });
  expect(s.bridge.send).toHaveBeenLastCalledWith(
    expect.any(String),
    expect.objectContaining({ type: "get_state" }),
  );
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_state",
      success: true,
      data: { isStreaming: false },
    },
  });
  expect(s.sessions.get("/a")?.busy).toBe(false);
  await s.sessions.close("/a");
});
it("最终消息与恢复历史都保留有序内容块，退出后不再展示工具执行中", async () => {
  const s = setup();
  await s.sessions.open("/a");
  s.receivers[0]({ kind: "started" });
  const content = [
    { type: "text", text: "先说明" },
    { type: "thinking", thinking: "分析" },
    { type: "toolCall", id: "t", name: "read", arguments: { path: "a.ts" } },
    { type: "text", text: "后说明" },
    { type: "image", data: "不应渲染" },
  ];
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_messages",
      success: true,
      data: { messages: [{ role: "assistant", content }] },
    },
  });
  expect(s.sessions.get("/a")?.items[0].blocks?.[2]).toMatchObject({
    type: "toolCall",
    toolCallId: "t",
  });
  expect(s.sessions.get("/a")?.items[0].blocks?.[4]).toEqual({
    type: "text",
    text: "[图片内容]",
  });
  expect(s.sessions.get("/a")?.items[1].toolStatus).toBe("pending");
  s.receivers[0]({
    kind: "rpc",
    record: { type: "tool_execution_start", toolCallId: "t", toolName: "read" },
  });
  s.receivers[0]({ kind: "exited", code: 1 });
  expect(s.sessions.get("/a")?.items[1].toolStatus).toBe("pending");
  await s.sessions.close("/a");
});
it("扩展状态清理终端颜色码，包括 ESC 丢失的 SGR，不改变额度和时间", async () => {
  const s = setup();
  await s.sessions.open("/a");
  const broken =
    "Codex 5小时[[38;5;3m75%[39m - [38;5;5m51小时12分[39m] 周[[38;5;3m--[39m - --]";
  const expected = "Codex 5小时[75% - 51小时12分] 周[-- - --]";
  for (const value of [
    broken,
    broken.replace(/\[(38;5;[35]|39)m/g, "\x1b[$1m"),
  ]) {
    for (const [method, field] of [
      ["setStatus", "statusText"],
      ["notify", "message"],
      ["setWorkingMessage", "text"],
    ]) {
      s.receivers[0]({
        kind: "rpc",
        record: { type: "extension_ui_request", method, [field]: value },
      });
      expect(s.sessions.get("/a")?.notice).toBe(expected);
    }
  }
  s.receivers[0]({
    kind: "rpc",
    record: {
      type: "extension_ui_request",
      method: "setStatus",
      statusText: "\x1b[39m",
    },
  });
  expect(s.sessions.get("/a")?.notice).toBeUndefined();
  await s.sessions.close("/a");
});
