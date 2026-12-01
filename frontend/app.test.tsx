import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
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
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  const terminal = screen.getByRole("region", { name: "终端 /a" });
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Beta",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  expect(document.body.contains(terminal)).toBe(true);
  expect(terminal.hidden).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Lure" }));
  expect(document.body.contains(terminal)).toBe(true);
  expect(screen.getByRole("heading", { name: "项目工作区" })).toBeDefined();
});
it("桌面不拦截 Ctrl/Command E，也不打开项目切换弹框", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Beta" });
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    expect(fireEvent.keyDown(window, { key: "e", ...modifier })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Beta" }));
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  const input = screen.getByRole("textbox", { name: "/b" });
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    expect(fireEvent.keyDown(input, { key: "e", ...modifier })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  }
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
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(screen.getByRole("complementary", { name: "项目导航" })).toBeDefined();
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "使用深色外观" }));
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "使用浅色外观" }));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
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
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  expect(screen.queryByRole("region", { name: "终端 /a" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  expect(screen.getByRole("region", { name: "终端 /a" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Lure" }));
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("对话模式不挂载终端，关闭回收后才能更换模式", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /^对话模式/ }));
  expect(screen.getByRole("region", { name: "对话 /a" })).toBeDefined();
  expect(screen.queryByRole("region", { name: "终端 /a" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "关闭对话" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "对话 /a" })).toBeNull(),
  );
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: /^终端模式/ }));
  expect(screen.getByRole("region", { name: "终端 /a" })).toBeDefined();
});

it("状态筛选不改变侧栏，重置后恢复全部项目", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(screen.getByRole("button", { name: "运行中" }));
  expect(screen.getByText("没有符合筛选条件的项目")).toBeDefined();
  const navigation = screen.getByRole("navigation", { name: "项目列表导航" });
  expect(within(navigation).getByText("Alpha")).toBeDefined();
  expect(within(navigation).getByText("Beta")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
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

it("悬浮项目列表默认收起，Escape 收起并把焦点还给入口", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  const toggle = screen.getByRole("button", { name: "切换侧栏" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "项目首页" })).toBeDefined();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const navigation = screen.getByRole("navigation", { name: "项目列表导航" });
  const project = within(navigation).getByText("Alpha");
  project.closest("button")!.focus();
  fireEvent.keyDown(project, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "项目导航" })).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(toggle);
});

it("悬停项目按钮展开列表，移入浮层保持展开，离开后收起", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  const trigger = screen.getByRole("button", { name: "切换侧栏" });
  fireEvent.mouseEnter(trigger);
  const panel = screen.getByRole("complementary", { name: "项目导航" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(trigger, { detail: 1 });
  expect(screen.getByRole("complementary", { name: "项目导航" })).toBe(panel);
  fireEvent.mouseLeave(trigger, { relatedTarget: panel });
  fireEvent.mouseEnter(panel, { relatedTarget: trigger });
  expect(screen.getByRole("complementary", { name: "项目导航" })).toBe(panel);
  fireEvent.mouseLeave(panel, { relatedTarget: document.body });
  expect(screen.queryByRole("complementary", { name: "项目导航" })).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

it("键盘打开列表后可移入条目，焦点离开浮层时收起", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  const trigger = screen.getByRole("button", { name: "切换侧栏" });
  act(() => trigger.focus());
  fireEvent.click(trigger, { detail: 0 });
  const panel = screen.getByRole("complementary", { name: "项目导航" });
  const firstProject = within(panel).getByRole("button", { name: /Alpha/ });
  act(() => firstProject.focus());
  fireEvent.mouseLeave(panel, { relatedTarget: document.body });
  expect(screen.getByRole("complementary", { name: "项目导航" })).toBe(panel);
  act(() => screen.getByRole("button", { name: "项目首页" }).focus());
  expect(screen.queryByRole("complementary", { name: "项目导航" })).toBeNull();
});

it("从悬浮列表选项目后收起浮层并打开模式选择", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.mouseEnter(screen.getByRole("button", { name: "切换侧栏" }));
  const panel = screen.getByRole("complementary", { name: "项目导航" });
  fireEvent.click(within(panel).getByRole("button", { name: /Alpha/ }));
  expect(screen.queryByRole("complementary", { name: "项目导航" })).toBeNull();
  expect(
    screen.getByRole("dialog", { name: "打开项目 · Alpha" }),
  ).toBeDefined();
});
