import { describe, expect, it, vi } from "vitest";
import { Sessions, type Bridge, type RunEvent } from "./sessions";

function setup() {
  const receivers: ((event: RunEvent) => void)[] = [];
  const bridge: Bridge = {
    start: vi.fn(async (_id, _path, _size, receive) => {
      receivers.push(receive);
    }),
    stop: vi.fn(async () => {}),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
  };
  const changed = vi.fn();
  const sessions = new Sessions(bridge, changed);
  const output = vi.fn();
  return { sessions, bridge, changed, output, receivers };
}
const size = { columns: 80, rows: 24, pixelWidth: 640, pixelHeight: 384 };
describe("桌面会话", () => {
  it("同一项目只启动一次，原始字节不经过字符串解码", async () => {
    const s = setup();
    await s.sessions.open("/a", size, s.output);
    await s.sessions.open("/a", size, s.output);
    expect(s.bridge.start).toHaveBeenCalledTimes(1);
    s.receivers[0]({ kind: "output", bytes: [228, 184] });
    expect(s.output).toHaveBeenCalledWith(new Uint8Array([228, 184]));
  });
  it("关闭后丢弃迟到输出，不影响其他项目", async () => {
    const s = setup();
    await s.sessions.open("/a", size, s.output);
    await s.sessions.open("/b", size, s.output);
    await s.sessions.close("/a");
    s.receivers[0]({ kind: "output", bytes: [1] });
    expect(s.output).not.toHaveBeenCalled();
    expect(s.sessions.get("/b")).toBeDefined();
  });
  it("重启必须等旧进程回收，隔离旧代次", async () => {
    const s = setup();
    await s.sessions.open("/a", size, s.output);
    let resolve!: () => void;
    s.bridge.stop = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    const restarting = s.sessions.restart("/a", size, s.output);
    expect(s.bridge.start).toHaveBeenCalledTimes(1);
    resolve();
    await restarting;
    s.receivers[0]({ kind: "exited", code: 1 });
    s.receivers[1]({ kind: "started" });
    expect(s.sessions.get("/a")?.status).toBe("running");
  });
  it("回收失败不允许重启，并显示错误", async () => {
    const s = setup();
    await s.sessions.open("/a", size, s.output);
    s.bridge.stop = vi.fn(async () => {
      throw new Error("旧资源尚未回收");
    });
    await expect(s.sessions.restart("/a", size, s.output)).rejects.toThrow(
      "旧资源",
    );
    expect(s.bridge.start).toHaveBeenCalledTimes(1);
    expect(s.sessions.get("/a")?.error).toContain("旧资源");
  });
  it("启动和输入失败可见，不自动重试", async () => {
    const s = setup();
    s.bridge.start = vi.fn(async () => {
      throw new Error("未安装 Pi");
    });
    await s.sessions.open("/a", size, s.output);
    expect(s.sessions.get("/a")?.status).toBe("error");
    expect(s.sessions.get("/a")?.error).toContain("未安装 Pi");
  });
});
