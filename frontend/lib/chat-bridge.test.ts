import { afterEach, expect, it } from "vitest";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { chatBridge } from "./chat-bridge";
afterEach(clearMocks);
it("对话桥使用独立结构化 Channel，停止仍走统一回收入口", async () => {
  const calls: string[] = [];
  let received: unknown;
  mockIPC((command, args) => {
    calls.push(command);
    if (command === "start_chat")
      (
        (args as Record<string, unknown>).events as {
          onmessage: (value: unknown) => void;
        }
      ).onmessage({ kind: "started" });
  });
  await chatBridge.start("id", "/a", (event) => {
    received = event;
  });
  expect(received).toEqual({ kind: "started" });
  await chatBridge.send("id", { type: "abort", id: "abort" });
  await chatBridge.stop("id");
  expect(calls).toEqual(["start_chat", "send_chat", "stop_terminal"]);
});

it("历史查询和切换沿用 RPC 运行标识与 reference 接口", async () => {
  const calls: unknown[] = [];
  mockIPC((command, args) => {
    calls.push([command, args]);
  });
  await chatBridge.list!("run");
  await chatBridge.change!("run", "reference", true);
  expect(calls).toEqual([
    ["list_chat_sessions", { id: "run" }],
    ["change_chat_session", { id: "run", reference: "reference", stop: true }],
  ]);
});
