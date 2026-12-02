import { expect, it, vi } from "vitest";
import {
  ChatSessions,
  type ChatBridge,
  type SessionSnapshot,
  type ChatEvent,
} from "./chat";
async function setup() {
  let receive!: (event: ChatEvent) => void;
  const bridge: ChatBridge = {
    start: vi.fn(async (_id, _path, callback) => {
      receive = callback;
    }),
    send: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    list: vi.fn(async () => ({ sessions: [], skipped: 0 })),
    change: vi.fn(async () => ({
      cancelled: false,
      state: { sessionId: "b", sessionFile: "/b" },
      messages: [{ role: "user", content: "B" }],
    })),
  };
  const sessions = new ChatSessions(bridge, () => {});
  await sessions.open("/project");
  receive({ kind: "started" });
  for (const command of ["get_state", "get_messages"])
    receive({
      kind: "rpc",
      record: {
        type: "response",
        command,
        success: true,
        data:
          command === "get_state"
            ? { sessionId: "a", sessionFile: "/a" }
            : { messages: [{ role: "user", content: "A" }] },
      },
    });
  return { sessions, bridge, receive };
}
it("切换隔离迟到响应，成功后恢复各会话草稿", async () => {
  const { sessions, bridge, receive } = await setup();
  sessions.setDraft("/project", "A 草稿");
  let resolve!: (value: SessionSnapshot) => void;
  bridge.change = vi.fn(
    () =>
      new Promise<SessionSnapshot>((r) => {
        resolve = r;
      }),
  );
  const changing = sessions.changeSession("/project", "b", false);
  await sessions.changeSession("/project", "c", false);
  expect(bridge.change).toHaveBeenCalledTimes(1);
  receive({
    kind: "rpc",
    record: {
      type: "message_start",
      message: { role: "user", content: "迟到" },
    },
  });
  receive({
    kind: "rpc",
    record: { type: "extension_ui_request", id: "confirm", method: "confirm" },
  });
  expect(sessions.get("/project")?.requests).toHaveLength(1);
  resolve({
    cancelled: false,
    state: { sessionId: "b", sessionFile: "/b" },
    messages: [{ role: "user", content: "B" }],
  });
  await changing;
  expect(sessions.get("/project")?.items[0].text).toBe("B");
  expect(sessions.get("/project")?.draft).toBe("");
  bridge.change = vi.fn(async () => ({
    cancelled: false,
    state: { sessionId: "a", sessionFile: "/a" },
    messages: [{ role: "user", content: "A" }],
  }));
  await sessions.changeSession("/project", "a", false);
  expect(sessions.get("/project")?.draft).toBe("A 草稿");
  await sessions.close("/project");
});
it("扩展取消保留正文，目标消息加载失败不允许发送", async () => {
  const { sessions, bridge } = await setup();
  bridge.change = vi.fn(async () => ({
    cancelled: true,
    state: {},
    messages: null,
  }));
  await sessions.changeSession("/project", "b", false);
  expect(sessions.get("/project")?.items[0].text).toBe("A");
  bridge.change = vi.fn(async () => ({
    cancelled: false,
    state: { sessionId: "b", sessionFile: "/b" },
    messages: null,
    error: "恢复失败",
  }));
  await sessions.changeSession("/project", "b", false);
  expect(sessions.get("/project")?.status).toBe("error");
  expect(sessions.get("/project")?.items).toHaveLength(0);
  const count = vi.mocked(bridge.send).mock.calls.length;
  await sessions.prompt("/project", "不应发送");
  expect(vi.mocked(bridge.send).mock.calls).toHaveLength(count);
  await sessions.close("/project");
});

it("取消发生在停止之后时，按权威状态结束忙碌，不串阅读位置", async () => {
  const { sessions, bridge } = await setup();
  const original = sessions.get("/project")!;
  original.busy = true;
  original.reading = { top: 123, following: false, expanded: { group: true } };
  bridge.change = vi.fn(async () => ({
    cancelled: true,
    state: { isStreaming: false },
    messages: [{ role: "user", content: "A" }],
  }));
  await sessions.changeSession("/project", "b", true);
  expect(original.busy).toBe(false);
  expect(original.reading.top).toBe(123);
  bridge.change = vi.fn(async () => ({
    cancelled: false,
    state: { sessionId: "b", sessionFile: "/b" },
    messages: [],
  }));
  await sessions.changeSession("/project", "b", false);
  expect(original.reading.top).toBe(0);
  bridge.change = vi.fn(async () => ({
    cancelled: false,
    state: { sessionId: "a", sessionFile: "/a" },
    messages: [],
  }));
  await sessions.changeSession("/project", "a", false);
  expect(original.reading).toEqual({
    top: 123,
    following: false,
    expanded: { group: true },
  });
  await sessions.close("/project");
});

it("超时不自动重复新建；旧操作代次事件不污染恢复后的正文", async () => {
  const { sessions, bridge, receive } = await setup();
  bridge.change = vi.fn(async () => {
    throw new Error("会话请求超时");
  });
  await sessions.changeSession("/project", null, false);
  expect(bridge.change).toHaveBeenCalledTimes(1);
  expect(sessions.get("/project")?.status).toBe("error");
  bridge.change = vi.fn(async () => ({
    epoch: 2,
    cancelled: false,
    state: { sessionId: "b", sessionFile: "/b" },
    messages: [],
  }));
  await sessions.changeSession("/project", "b", false);
  receive({
    kind: "rpc",
    epoch: 1,
    record: {
      type: "message_start",
      message: { role: "user", content: "迟到旧消息" },
    },
  });
  expect(sessions.get("/project")?.items).toHaveLength(0);
  await sessions.close("/project");
});

it("RPC 状态就绪前不查询历史，避免初始化时闪现接口异常", async () => {
  let receive!: (event: ChatEvent) => void;
  const commands: Record<string, unknown>[] = [];
  const list = vi.fn(async () => ({ sessions: [], skipped: 0 }));
  const sessions = new ChatSessions(
    {
      start: async (_id, _path, callback) => {
        receive = callback;
      },
      send: async (_id, command) => {
        commands.push(command);
      },
      list,
      stop: async () => {},
    },
    () => {},
  );
  await sessions.open("/initializing");
  await sessions.refreshHistory("/initializing");
  expect(list).not.toHaveBeenCalled();
  receive({ kind: "started" });
  await sessions.refreshHistory("/initializing");
  expect(list).not.toHaveBeenCalled();
  receive({
    kind: "rpc",
    record: {
      type: "response",
      command: "get_state",
      id: commands.find((c) => c.type === "get_state")!.id,
      success: true,
      data: { sessionFile: "/tmp/session.jsonl" },
    },
  });
  expect(list).toHaveBeenCalledTimes(1);
  await sessions.close("/initializing");
});
