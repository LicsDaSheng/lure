import { afterEach, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
afterEach(() => {
  clearMocks();
  vi.resetModules();
});
it("初始化只执行一次，IPC 保留原始字节和窗口通道", async () => {
  const calls: string[] = [];
  mockIPC((command, args) => {
    calls.push(command);
    if (command === "list_projects") return [{ name: "Alpha", path: "/a" }];
    if (command === "start_terminal")
      (
        (args as Record<string, unknown>).events as {
          onmessage: (event: unknown) => void;
        }
      ).onmessage({
        kind: "output",
        bytes: [255],
      });
    if (command === "detect_links") return [];
    if (command === "save_clipboard_image") return "/tmp/image.png";
  });
  const api = await import("./bridge");
  expect(await api.listProjects()).toHaveLength(1);
  await api.listProjects();
  expect(calls.filter((call) => call === "initialize_desktop")).toHaveLength(1);
  const receive = vi.fn();
  await api.bridge.start(
    "id",
    "/a",
    { columns: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 },
    receive,
  );
  expect(receive).toHaveBeenCalledWith({ kind: "output", bytes: [255] });
  await api.bridge.write("id", [255]);
  await api.bridge.resize("id", {
    columns: 80,
    rows: 24,
    pixelWidth: 0,
    pixelHeight: 0,
  });
  await api.bridge.stop("id");
  await api.addProject("/b", "Beta");
  await api.openLink("https://example.com", "/a");
  expect(await api.detectLinks([])).toEqual([]);
  expect(await api.saveClipboardImage(new Uint8Array([1]), "image/png")).toBe(
    "/tmp/image.png",
  );
});
it("初始化失败允许下一次重试，不读取部分状态", async () => {
  let count = 0;
  mockIPC((command) => {
    if (command === "initialize_desktop" && count++ === 0)
      throw new Error("资源未回收");
    return [];
  });
  const api = await import("./bridge");
  await expect(api.listProjects()).rejects.toThrow("资源未回收");
  await expect(api.listProjects()).resolves.toEqual([]);
});
