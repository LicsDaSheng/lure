import { afterEach, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import {
  createManagedBridge,
  queryHistory,
  type ActiveRun,
} from "./managed-chat-bridge";

afterEach(clearMocks);

it("仅通过读取历史查询分页，不创建进程", async () => {
  const commands = vi.fn(() => ({ sessions: [], skipped: 0 }));
  mockIPC(commands);
  await queryHistory("/项目", "页引用");
  expect(commands.mock.calls).toStrictEqual([
    ["query_project_sessions", { path: "/项目", cursor: "页引用" }],
  ]);
});

it("旧视图代次的迟到正文不投递，控制回执仍归属原会话", async () => {
  const observer = vi.fn();
  const first = vi.fn();
  const second = vi.fn();
  const active: ActiveRun[] = [
    {
      id: "1",
      project: "/项目",
      reference: "a",
      busy: true,
      ready: true,
      title: "对话甲",
      isDraft: false,
    },
    {
      id: "2",
      project: "/项目",
      reference: "b",
      busy: false,
      ready: true,
      title: "对话乙",
      isDraft: false,
    },
  ];
  let events: unknown[] = [];
  let quotaStatus: string | null = "乙 51%";
  let releaseOldView: (() => void) | undefined;
  mockIPC((command, payload) => {
    if (command === "open_history_chat")
      return (payload as { reference: string }).reference === "a" ? "1" : "2";
    if (command === "poll_chats") {
      const view = (payload as { view?: [string, number] }).view;
      if (view?.[0] === "1")
        return new Promise((resolve) => {
          releaseOldView = () =>
            resolve({
              active,
              events: [],
              snapshotBusy: false,
              quotaStatus: "甲 75%",
            });
        });
      const batch = events;
      events = [];
      return {
        active,
        events: batch,
        snapshotBusy: false,
        quotaStatus,
      };
    }
    throw new Error(`意外请求：${command}`);
  });
  const client = createManagedBridge();
  await client.bridge.start("a", "/项目", first, "a");
  await client.bridge.start("b", "/项目", second, "b");
  const old = client.bridge.setView!("a");
  const stop = client.watch(observer, (error) => {
    throw error;
  });
  await vi.waitFor(() => expect(releaseOldView).toBeDefined());
  const current = client.bridge.setView!("b");
  const stale = { kind: "rpc", epoch: old, record: { type: "message_update" } };
  const receipt = {
    kind: "rpc",
    epoch: 0,
    record: { type: "response", id: "prompt" },
  };
  const visible = {
    kind: "rpc",
    epoch: current,
    record: { type: "message_end" },
  };
  events = [
    ["1", stale],
    ["1", receipt],
    ["2", visible],
  ];
  releaseOldView!();
  try {
    await vi.waitFor(() => expect(second).toHaveBeenCalledWith(visible));
    expect(second).toHaveBeenCalledWith({
      kind: "quotaStatus",
      text: "乙 51%",
    });
    expect(first).toHaveBeenCalledWith(receipt);
    expect(first).not.toHaveBeenCalledWith(stale);
    expect(first).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "quotaStatus" }),
    );
    expect(second).not.toHaveBeenCalledWith({
      kind: "quotaStatus",
      text: "甲 75%",
    });
    expect(observer).toHaveBeenCalledWith(active);
    quotaStatus = null;
    await vi.waitFor(() =>
      expect(second).toHaveBeenCalledWith({ kind: "quotaStatus", text: null }),
    );
  } finally {
    stop();
  }
});
