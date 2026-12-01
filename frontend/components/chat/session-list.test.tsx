import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionListCard } from "./session-list";
afterEach(cleanup);
it("选择态与切换目标分离，刷新保留已有条目", () => {
  const change = vi.fn();
  const view = render(
    <SessionListCard
      entries={[
        {
          id: "a",
          reference: "a",
          cwd: "/a",
          summary: "中文历史",
          created: "2026",
          modified: 0,
          messageCount: 1,
        },
      ]}
      current="a"
      loading
      onRefresh={() => {}}
      onSelect={change}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "中文历史" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(screen.getByText("刷新中…")).toBeTruthy();
  view.rerender(
    <SessionListCard
      entries={[
        {
          id: "a",
          reference: "a",
          cwd: "/a",
          summary: "中文历史",
          created: "2026",
          modified: 0,
          messageCount: 1,
        },
      ]}
      operation="new"
      loading={false}
      onRefresh={() => {}}
      onSelect={change}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "中文历史" }));
  expect(change).not.toHaveBeenCalled();
});

it("新建前明确确认停止，取消不会发出操作，刷新和错误重试可用", async () => {
  const { ChatSessions } = await import("../../lib/chat");
  const { SessionHistory } = await import("./session-list");
  const sessions = new ChatSessions(
    {
      start: async () => {},
      send: async () => {},
      stop: async () => {},
    },
    () => {},
  );
  await sessions.open("/a");
  const session = sessions.get("/a")!;
  session.alive = true;
  session.status = "ready";
  session.busy = true;
  session.historyError = "暂时无法获取历史列表";
  const change = vi.spyOn(sessions, "changeSession").mockResolvedValue();
  const refresh = vi.spyOn(sessions, "refreshHistory").mockResolvedValue();
  render(<SessionHistory path="/a" session={session} sessions={sessions} />);
  fireEvent.click(screen.getByRole("button", { name: "新建对话" }));
  expect(screen.getByRole("dialog", { name: "停止当前任务？" })).toBeTruthy();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "新建对话" }));
  fireEvent.click(screen.getByRole("button", { name: "停止并继续" }));
  expect(change).toHaveBeenCalledWith("/a", null, true);
  fireEvent.click(screen.getByRole("button", { name: "刷新历史列表" }));
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(refresh).toHaveBeenCalledTimes(2);
  await sessions.close("/a");
});

it("窄窗口入口打开可键盘导航的历史弹框", async () => {
  const { ChatSessions } = await import("../../lib/chat");
  const { SessionHistory } = await import("./session-list");
  const sessions = new ChatSessions(
    {
      start: async () => {},
      send: async () => {},
      stop: async () => {},
    },
    () => {},
  );
  await sessions.open("/a");
  const session = sessions.get("/a")!;
  session.alive = true;
  session.status = "ready";
  const change = vi.spyOn(sessions, "changeSession").mockResolvedValue();
  const refresh = vi.spyOn(sessions, "refreshHistory").mockResolvedValue();
  render(<SessionHistory path="/a" session={session} sessions={sessions} />);
  fireEvent.click(screen.getByRole("button", { name: "对话历史" }));
  expect(screen.getByRole("dialog", { name: "项目对话历史" })).toBeTruthy();
  expect(refresh).toHaveBeenCalledTimes(1);
  const dialog = screen.getByRole("dialog", { name: "项目对话历史" });
  fireEvent.click(dialog.querySelector('button[aria-label="新建对话"]')!);
  expect(change).toHaveBeenCalledWith("/a", null, false);
  expect(screen.queryByRole("dialog")).toBeNull();
  await sessions.close("/a");
});
