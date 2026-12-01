import { expect, it, vi } from "vitest";
import { Sessions, type Bridge } from "./sessions";
it("启动 IPC 尚未完成时关闭，必须等待启动注册完成再停止", async () => {
  let resolve!: () => void;
  const bridge: Bridge = {
    start: vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    ),
    stop: vi.fn(async () => {}),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
  };
  const sessions = new Sessions(bridge, vi.fn());
  const starting = sessions.open(
    "/a",
    { columns: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 },
    vi.fn(),
  );
  const closing = sessions.close("/a");
  expect(bridge.stop).not.toHaveBeenCalled();
  resolve();
  await starting;
  await closing;
  expect(bridge.stop).toHaveBeenCalledTimes(1);
  expect(sessions.get("/a")).toBeUndefined();
});
