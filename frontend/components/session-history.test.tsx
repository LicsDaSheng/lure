import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionHistory } from "./session-history";
import { ChatSessions } from "../lib/chat";
afterEach(cleanup);
async function setup() {
  const sessions = new ChatSessions(
    { start: async () => {}, send: async () => {}, stop: async () => {} },
    () => {},
  );
  await sessions.open("/test");
  const session = sessions.get("/test")!;
  session.alive = true;
  session.status = "ready";
  session.history = {
    sessions: [
      {
        id: "id",
        reference: "ref",
        cwd: "/test",
        created: "",
        name: "目标会话",
        summary: "摘要",
        modified: 1,
        messageCount: 2,
      },
    ],
    skipped: 2,
    currentReference: "ref",
  };
  const change = vi.spyOn(sessions, "changeSession").mockResolvedValue();
  const refresh = vi.spyOn(sessions, "refreshHistory").mockResolvedValue();
  return { sessions, session, change, refresh };
}
it("保留侧栏样式，通过 RPC reference 切换而非扩展会话 ID", async () => {
  const s = await setup();
  render(
    <SessionHistory project={{ name: "测试项目", path: "/test" }} {...s} />,
  );
  const button = screen.getByRole("button", { name: "切换到 目标会话" });
  expect(button.className).toBe("history-item");
  expect(button.getAttribute("aria-current")).toBe("true");
  fireEvent.click(button);
  expect(s.change).toHaveBeenCalledWith("/test", "ref", false);
  expect(screen.getByText("已跳过 2 个无法读取的会话文件")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "刷新历史对话" }));
  expect(s.refresh).toHaveBeenCalledWith("/test");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "不存在" },
  });
  expect(screen.getByText("没有匹配的对话")).toBeDefined();
});
it("忙碌时先确认，取消不切换；确认后走停止并切换接口", async () => {
  const s = await setup();
  s.session.busy = true;
  render(
    <SessionHistory project={{ name: "测试项目", path: "/test" }} {...s} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "切换到 目标会话" }));
  expect(s.change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(s.change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "新建对话" }));
  fireEvent.click(screen.getByRole("button", { name: "停止并继续" }));
  expect(s.change).toHaveBeenCalledWith("/test", null, true);
});
it("切换期间禁止重复操作，读取失败可重试", async () => {
  const s = await setup();
  s.session.operation = "ref";
  s.session.historyError = "权限不足";
  render(
    <SessionHistory project={{ name: "测试项目", path: "/test" }} {...s} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "切换到 目标会话" }));
  expect(s.change).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("权限不足");
});

it("历史列表加载时显示动画而非旧错误，完成后显示结果", async () => {
  const s = await setup();
  s.session.history = undefined;
  s.session.historyLoading = true;
  s.session.historyError = "上次读取失败";
  const props = { project: { name: "测试项目", path: "/test" }, ...s };
  const view = render(<SessionHistory {...props} />);
  expect(screen.getByRole("status", { name: "加载历史对话" })).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("当前项目暂无历史对话")).toBeNull();
  s.session.historyLoading = false;
  s.session.historyError = undefined;
  s.session.history = { sessions: [], skipped: 0 };
  view.rerender(<SessionHistory {...props} />);
  expect(screen.queryByRole("status", { name: "加载历史对话" })).toBeNull();
  expect(screen.getByText("当前项目暂无历史对话")).toBeDefined();
});
it("刷新期间保留历史条目并显示加载动画", async () => {
  const s = await setup();
  s.session.historyLoading = true;
  render(
    <SessionHistory project={{ name: "测试项目", path: "/test" }} {...s} />,
  );
  expect(screen.getByRole("status", { name: "加载历史对话" })).toBeDefined();
  expect(screen.getByRole("button", { name: "切换到 目标会话" })).toBeDefined();
});
