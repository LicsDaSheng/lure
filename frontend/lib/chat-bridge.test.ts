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
