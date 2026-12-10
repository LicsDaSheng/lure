import { afterEach, expect, it, vi } from "vitest";
import {
  ChatSessions,
  type ChatBridge,
  type ChatEvent,
  type RpcRecord,
} from "./chat";
const a = { provider: "one", id: "same", name: "模型 A", contextWindow: 100 };
const b = { provider: "two", id: "same", name: "模型 B" };
const opened: ChatSessions[] = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.close("/a");
  vi.useRealTimers();
});
async function setup() {
  let receive!: (e: ChatEvent) => void;
  const bridge: ChatBridge = {
    start: vi.fn(async (_id, _path, cb) => {
      receive = cb;
    }),
    send: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    change: vi.fn(async () => ({
      cancelled: false,
      state: { model: b },
      messages: [],
    })),
  };
  const s = new ChatSessions(bridge, vi.fn());
  opened.push(s);
  await s.open("/a");
  receive({ kind: "started" });
  const reply = (
    command: string,
    data: RpcRecord,
    success = true,
    id?: unknown,
  ) =>
    receive({
      kind: "rpc",
      record: {
        type: "response",
        command,
        data,
        success,
        error: "模型不可用",
        ...(id ? { id } : {}),
      },
    });
  reply("get_state", { model: a });
  reply("get_messages", { messages: [] });
  return { s, bridge, reply };
}
it("启动通过现有进程查询完整模型列表和当前模型", async () => {
  const { s, bridge, reply } = await setup();
  expect(bridge.send).toHaveBeenCalledWith(
    s.get("/a")!.id,
    expect.objectContaining({ type: "get_available_models" }),
  );
  reply("get_available_models", { models: [a, b] });
  expect(s.get("/a")?.models).toEqual([a, b]);
  expect(s.get("/a")?.model).toEqual(a);
});
it("同 id 不同供应商可切换，确认成功前不改变当前模型且防重复提交", async () => {
  const { s, bridge, reply } = await setup();
  reply("get_available_models", { models: [a, b] });
  await s.setModel("/a", b);
  await s.setModel("/a", a);
  expect(
    vi.mocked(bridge.send).mock.calls.filter(([, c]) => c.type === "set_model"),
  ).toHaveLength(1);
  expect(bridge.send).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      type: "set_model",
      provider: "two",
      modelId: "same",
    }),
  );
  expect(s.get("/a")?.model).toEqual(a);
  reply("set_model", b);
  expect(s.get("/a")?.model).toEqual(b);
  expect(s.get("/a")?.modelSwitching).toBe(false);
});
it("失败保留选中项与就绪状态，允许重试；不接受列表外模型", async () => {
  const { s, bridge, reply } = await setup();
  reply("get_available_models", { models: [a, b] });
  await s.setModel("/a", { provider: "x", id: "x" });
  expect(
    vi.mocked(bridge.send).mock.calls.some(([, c]) => c.type === "set_model"),
  ).toBe(false);
  await s.setModel("/a", b);
  reply("set_model", {}, false);
  expect(s.get("/a")).toMatchObject({
    model: a,
    status: "ready",
    modelError: "模型不可用",
    modelSwitching: false,
  });
  await s.setModel("/a", b);
  reply("set_model", b);
  expect(s.get("/a")?.modelError).toBeUndefined();
});
it("列表查询失败和超时不破坏对话连接，可重新查询空列表", async () => {
  vi.useFakeTimers();
  const { s, reply } = await setup();
  reply("get_available_models", {}, false);
  expect(s.get("/a")).toMatchObject({
    status: "ready",
    modelsLoading: false,
    modelError: "模型不可用",
  });
  await s.refreshModels("/a");
  await vi.advanceTimersByTimeAsync(30000);
  expect(s.get("/a")?.status).toBe("ready");
  expect(s.get("/a")?.modelsLoading).toBe(false);
  await s.refreshModels("/a");
  reply("get_available_models", { models: [] });
  expect(s.get("/a")?.models).toEqual([]);
  expect(s.get("/a")?.modelError).toBeUndefined();
});
it("IPC 发送失败仅显示模型错误", async () => {
  const { s, bridge, reply } = await setup();
  reply("get_available_models", { models: [a, b] });
  bridge.send = vi.fn(async () => {
    throw new Error("发送失败");
  });
  await s.setModel("/a", b);
  expect(s.get("/a")).toMatchObject({
    status: "ready",
    model: a,
    modelSwitching: false,
  });
  expect(s.get("/a")?.modelError).toContain("发送失败");
});
it("切换会话读取新的当前模型，并重新请求状态；旧请求不能覆盖", async () => {
  const { s, bridge, reply } = await setup();
  const old = vi
    .mocked(bridge.send)
    .mock.calls.find(([, c]) => c.type === "get_available_models")![1];
  await s.changeSession("/a", "other", false);
  expect(s.get("/a")?.model).toEqual(b);
  reply("get_available_models", { models: [a] }, true, old.id);
  expect(s.get("/a")?.models).toEqual([]);
  expect(
    vi.mocked(bridge.send).mock.calls.filter(([, c]) => c.type === "get_state")
      .length,
  ).toBe(2);
  reply("get_state", { model: null });
  expect(s.get("/a")?.model).toBeNull();
});
it("切换前发出的状态响应不能覆盖切换成功的新模型", async () => {
  const { s, bridge, reply } = await setup();
  reply("get_available_models", { models: [a, b] });
  await s.abort("/a");
  const oldState = vi
    .mocked(bridge.send)
    .mock.calls.filter(([, c]) => c.type === "get_state")
    .at(-1)![1];
  await s.setModel("/a", b);
  reply("set_model", b);
  reply("get_state", { model: a }, true, oldState.id);
  expect(s.get("/a")?.model).toEqual(b);
});
it("切换响应超时保留原模型，工作中或有扩展请求时不能切换", async () => {
  vi.useFakeTimers();
  const { s, bridge, reply } = await setup();
  reply("get_available_models", { models: [a, b] });
  s.get("/a")!.busy = true;
  await s.setModel("/a", b);
  expect(
    vi.mocked(bridge.send).mock.calls.some(([, c]) => c.type === "set_model"),
  ).toBe(false);
  s.get("/a")!.busy = false;
  await s.setModel("/a", b);
  s.setDraft("/a", "暂缓发送");
  await s.prompt("/a", "暂缓发送");
  expect(s.get("/a")?.draft).toBe("暂缓发送");
  await vi.advanceTimersByTimeAsync(30000);
  expect(s.get("/a")).toMatchObject({
    status: "ready",
    model: a,
    modelSwitching: false,
  });
  expect(s.get("/a")?.modelError).toContain("超时");
});
