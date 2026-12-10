import { afterEach, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
afterEach(() => {
  clearMocks();
  vi.resetModules();
});
it("初始化只执行一次，项目登记与链接使用桌面 IPC", async () => {
  const calls: string[] = [];
  mockIPC((command) => {
    calls.push(command);
    if (command === "list_projects") return [{ name: "Alpha", path: "/a" }];
  });
  const api = await import("./bridge");
  expect(await api.listProjects()).toHaveLength(1);
  await api.listProjects();
  expect(calls.filter((call) => call === "initialize_desktop")).toHaveLength(1);
  await api.addProject("/b", "Beta");
  await api.openLink("https://example.com", "/a");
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
it("Git 查询只通过独立的桌面命令读取指定项目", async () => {
  const request = vi.fn(() => ({ kind: "noRepo" }));
  mockIPC(request);
  const api = await import("./bridge");
  await expect(api.queryProjectGit("/a")).resolves.toEqual({ kind: "noRepo" });
  expect(request.mock.calls).toEqual([["query_project_git", { path: "/a" }]]);
});
