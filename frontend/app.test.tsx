import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { App } from "./app";
const fixtures = vi.hoisted(() => ({
  projects: [
    { name: "Alpha", path: "/a" },
    { name: "Beta", path: "/b" },
  ],
  list: vi.fn(),
  add: vi.fn(),
  open: vi.fn(),
}));
vi.mock("./lib/bridge", () => ({
  bridge: { start: vi.fn(), stop: vi.fn(), write: vi.fn(), resize: vi.fn() },
  listProjects: fixtures.list,
  addProject: fixtures.add,
}));
vi.mock("./lib/chat-bridge", () => ({
  chatBridge: {
    start: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  },
}));
vi.mock("./components/chat/pane", () => ({
  ChatPane: ({
    path,
    active,
    onClose,
  }: {
    path: string;
    active: boolean;
    onClose: () => void;
  }) => (
    <section hidden={!active} aria-label={`对话 ${path}`}>
      <button onClick={onClose}>关闭对话</button>
    </section>
  ),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: fixtures.open }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));
vi.mock("./components/terminal", () => ({
  TerminalPane: ({
    path,
    active,
    onClose,
  }: {
    path: string;
    active: boolean;
    onClose: () => void;
  }) => (
    <section aria-label={`终端 ${path}`} hidden={!active}>
      <textarea aria-label={path} />
      <button onClick={onClose}>停止 {path}</button>
    </section>
  ),
}));
beforeEach(() => {
  fixtures.list.mockResolvedValue(fixtures.projects);
  fixtures.add.mockResolvedValue([
    ...fixtures.projects,
    { name: "Gamma", path: "/c" },
  ]);
  fixtures.open.mockResolvedValue("/c");
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("切换项目与返回首页不卸载已有终端", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Alpha"));
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  const terminal = screen.getByRole("region", { name: "终端 /a" });
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Beta"));
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  expect(document.body.contains(terminal)).toBe(true);
  expect(terminal.hidden).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Lure" }));
  expect(document.body.contains(terminal)).toBe(true);
  expect(screen.getByRole("heading", { name: "项目工作区" })).toBeDefined();
});
it("项目切换弹框默认选中当前项目而不是第一项", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Beta" });
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Beta"));
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  fireEvent.keyDown(window, { key: "e", ctrlKey: true });
  await screen.findByRole("dialog", { name: "切换项目" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "Beta",
  );
});
it("原生目录选择后保存名称，首页创建不自动启动", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
  const input = await screen.findByRole("textbox", { name: "项目名称" });
  fireEvent.change(input, { target: { value: "Gamma" } });
  fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
  await waitFor(() => expect(fixtures.add).toHaveBeenCalledWith("/c", "Gamma"));
  expect(screen.queryByRole("region", { name: "终端 /c" })).toBeNull();
});
it("键盘切换侧栏，按钮可切换深浅主题", async () => {
  render(<App />);
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "切换深色主题" }));
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "切换浅色主题" }));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
});
it("切换弹框通过方向键和 Enter 打开项目，Escape 关闭", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.keyDown(dialog, { key: "ArrowDown" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "Beta",
  );
  fireEvent.keyDown(dialog, { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  expect(screen.getByRole("region", { name: "终端 /b" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "切换项目" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
it("读取失败可重试，目录选择取消不创建", async () => {
  fixtures.list.mockRejectedValueOnce(new Error("列表读取失败"));
  fixtures.open.mockResolvedValueOnce(null);
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "列表读取失败",
  );
  fireEvent.click(screen.getByRole("button", { name: "重新读取项目" }));
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
  await waitFor(() => expect(fixtures.open).toHaveBeenCalled());
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "未打开" }));
  expect(screen.getByRole("heading", { name: "Alpha" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "运行中" }));
  expect(screen.getByText("没有符合筛选条件的项目")).toBeDefined();
});
it("未打开项目先选模式，取消不挂载运行区；已打开项目直接进入", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Alpha"));
  expect(screen.queryByRole("region", { name: "终端 /a" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Alpha"));
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  expect(screen.getByRole("region", { name: "终端 /a" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Lure" }));
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Alpha"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("对话模式不挂载终端，关闭回收后才能更换模式", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Alpha"));
  fireEvent.click(screen.getByRole("button", { name: /^对话模式/ }));
  expect(screen.getByRole("region", { name: "对话 /a" })).toBeDefined();
  expect(screen.queryByRole("region", { name: "终端 /a" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "对话 /a" })).toBeNull(),
  );
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Alpha"));
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  expect(screen.getByRole("region", { name: "终端 /a" })).toBeDefined();
});

it("按项目名和路径搜索，与状态筛选组合且不改变侧栏", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  const search = screen.getByRole("searchbox", { name: "搜索项目" });
  fireEvent.change(search, { target: { value: " ALPHA " } });
  expect(screen.getByRole("heading", { name: "Alpha" })).toBeDefined();
  expect(screen.queryByRole("heading", { name: "Beta" })).toBeNull();
  expect(
    within(screen.getByRole("navigation")).getByText("Beta"),
  ).toBeDefined();
  fireEvent.change(search, { target: { value: "/b" } });
  expect(screen.getByRole("heading", { name: "Beta" })).toBeDefined();
  expect(screen.queryByRole("heading", { name: "Alpha" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "运行中" }));
  expect(screen.getByText("没有符合筛选条件的项目")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  expect((search as HTMLInputElement).value).toBe("");
  expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(2);
});

it("列表视图和名称排序保留打开项目的模式选择行为", async () => {
  fixtures.list.mockResolvedValueOnce([...fixtures.projects].reverse());
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(
    screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
  ).toEqual(["Beta", "Alpha"]);
  fireEvent.change(screen.getByRole("combobox", { name: "项目排序" }), {
    target: { value: "name" },
  });
  expect(
    screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
  ).toEqual(["Alpha", "Beta"]);
  fireEvent.click(screen.getByRole("button", { name: "列表视图" }));
  expect(
    screen
      .getByRole("button", { name: "列表视图" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  expect(
    screen.getByRole("dialog", { name: "打开项目 · Alpha" }),
  ).toBeDefined();
  expect(screen.queryByRole("region", { name: "终端 /a" })).toBeNull();
});
