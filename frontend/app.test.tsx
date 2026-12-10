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
  history: vi.fn(),
  chatStart: vi.fn(),
  chatStop: vi.fn(),
  proxy: vi.fn(),
  add: vi.fn(),
  open: vi.fn(),
}));
let systemDark: boolean;
const systemThemeEvents = new EventTarget();

function setSystemDark(dark: boolean) {
  systemDark = dark;
  act(() => systemThemeEvents.dispatchEvent(new Event("change")));
}

function selectTheme(value: "light" | "dark") {
  if (document.documentElement.dataset.theme !== value) {
    fireEvent.click(screen.getByRole("button", { name: /切换为[深浅]色/ }));
  }
}
vi.mock("./lib/bridge", () => ({
  setProxyEnabled: fixtures.proxy,
  listProjects: fixtures.list,
  listChatSessions: fixtures.history,
  addProject: fixtures.add,
  queryProjectGit: vi.fn(async () => ({ kind: "noRepo" })),
}));
vi.mock("./lib/chat-bridge", () => ({
  chatBridge: {
    start: fixtures.chatStart,
    send: vi.fn(async () => {}),
    stop: fixtures.chatStop,
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: fixtures.open }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));
beforeEach(() => {
  systemDark = false;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return systemDark;
    },
    addEventListener:
      systemThemeEvents.addEventListener.bind(systemThemeEvents),
    removeEventListener:
      systemThemeEvents.removeEventListener.bind(systemThemeEvents),
  }));
  fixtures.chatStart.mockReset().mockResolvedValue(undefined);
  fixtures.chatStop.mockReset().mockResolvedValue(undefined);
  fixtures.proxy.mockResolvedValue(undefined);
  fixtures.list.mockResolvedValue(fixtures.projects);
  fixtures.history.mockResolvedValue({ sessions: [], skipped: 0 });
  fixtures.add.mockResolvedValue([
    ...fixtures.projects,
    { name: "Gamma", path: "/c" },
  ]);
  fixtures.open.mockResolvedValue("/c");
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it("Escape 先关闭 Git 详情，再将焦点还给输入框", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  await screen.findByText("No Git repo");
  const status = screen.getByRole("group", { name: "Git status" });
  act(() => status.focus());
  expect(screen.getByRole("tooltip").textContent).toBe("Not a Git worktree");
  fireEvent.keyDown(status, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(document.activeElement).toBe(status);
  fireEvent.keyDown(status, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "发送给 Pi 的消息" }),
  );
});

it("代理默认关闭，切换时回收全部工作区后设置代理并重建", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(
    screen
      .getByRole("button", { name: "开启代理" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "开启代理" }));
  await waitFor(() => expect(fixtures.proxy).toHaveBeenCalledWith(true));
  expect(
    screen
      .getByRole("button", { name: "关闭代理" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "关闭代理" }));
  await waitFor(() => expect(fixtures.proxy).toHaveBeenCalledWith(false));
});

it("回收失败时保持代理关闭且不覆盖原连接", async () => {
  fixtures.chatStart.mockResolvedValue(undefined);
  fixtures.chatStop.mockRejectedValue(new Error("回收失败"));
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  await waitFor(() => expect(fixtures.chatStart).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "开启代理" }));
  await screen.findAllByRole("alert");
  expect(fixtures.proxy).not.toHaveBeenCalled();
  expect(
    screen
      .getByRole("button", { name: "开启代理" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
});

it("切换代理时先回收两个后台 RPC，再设置代理并重新连接", async () => {
  const events: string[] = [];
  fixtures.chatStart.mockImplementation(async (_id, path) => {
    events.push(`start:${path}`);
  });
  fixtures.chatStop.mockImplementation(async () => {
    events.push("stop");
  });
  fixtures.proxy.mockImplementation(async () => {
    events.push("proxy");
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  const navigation = screen.getByRole("navigation", { name: "项目列表导航" });
  fireEvent.click(within(navigation).getByText("Alpha"));
  await waitFor(() => expect(events).toContain("start:/a"));
  fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Beta",
    ),
  );
  await waitFor(() => expect(events).toContain("start:/b"));
  fireEvent.click(screen.getByRole("button", { name: "开启代理" }));
  await waitFor(() =>
    expect(events.filter((event) => event === "start:/a")).toHaveLength(2),
  );
  await waitFor(() =>
    expect(events.filter((event) => event === "start:/b")).toHaveLength(2),
  );
  expect(events.slice(2, 5)).toEqual(["stop", "stop", "proxy"]);
});

it("切换项目与返回首页不卸载已有对话", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  const terminal = screen.getByRole("region", { name: "Pi 对话" });
  if (!screen.queryByRole("navigation", { name: "项目列表导航" }))
    fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Beta",
    ),
  );
  expect(document.body.contains(terminal)).toBe(true);
  expect(terminal.getAttribute("aria-hidden") === "true").toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Lure" }));
  expect(document.body.contains(terminal)).toBe(true);
  expect(screen.queryByRole("heading", { name: "项目工作区" })).toBeNull();
  expect(screen.queryByLabelText("项目概览")).toBeNull();
  expect(screen.getByRole("group", { name: "项目视图" })).toBeDefined();
});
it.each([{ metaKey: true }])(
  "M-e 仅对运行中项目编号，返回时复用当前对话 %j",
  async (modifier) => {
    fixtures.chatStart.mockImplementation(async (_id, _path, receive) => {
      receive({ kind: "started" });
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Alpha" });
    expect(fireEvent.keyDown(window, { key: "e", ...modifier })).toBe(false);
    const panel = screen.getByRole("dialog", { name: "切换项目" });
    expect(panel.querySelectorAll("kbd")).toHaveLength(0);
    expect(fireEvent.keyDown(document.activeElement!, { key: "1" })).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    const terminal = screen.getByRole("region", { name: "Pi 对话" });
    await waitFor(() => expect(fixtures.chatStart).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "发送给 Pi 的消息" }),
      {
        key: "e",
        ...modifier,
      },
    );
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "切换项目" })).getByRole(
        "button",
        { name: /Beta/ },
      ),
    );
    await waitFor(() => expect(fixtures.chatStart).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(window, { key: "e", ...modifier });
    fireEvent.keyDown(document.activeElement!, { key: "1" });
    expect(screen.getByRole("region", { name: "Pi 对话" })).toBe(terminal);
    expect(fixtures.chatStart).toHaveBeenCalledTimes(2);
    expect(fixtures.chatStop).not.toHaveBeenCalled();
  },
);

it("分组内按登记顺序，不受首页名称排序影响", async () => {
  fixtures.list.mockResolvedValueOnce([...fixtures.projects].reverse());
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.change(screen.getByRole("combobox", { name: "项目排序" }), {
    target: { value: "name" },
  });
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBeDefined();
});

it("M-e 编号选择回到项目当前对话，不重建 RPC", async () => {
  fixtures.chatStart.mockImplementationOnce(async (_id, _path, receive) => {
    receive({ kind: "started" });
  });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  const chat = await screen.findByRole("region", { name: "Pi 对话" });
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "切换项目" })).getByRole(
      "button",
      { name: /Beta/ },
    ),
  );
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBeDefined();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  fireEvent.keyDown(document.activeElement!, { key: "1" });
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBe(chat);
  expect(fixtures.chatStart).toHaveBeenCalledTimes(2);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("编号仅在列表展开时生效，组合输入与修饰数字不切换项目", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(fireEvent.keyDown(window, { key: "1" })).toBe(true);
  expect(
    fireEvent.keyDown(window, { key: "e", metaKey: true, isComposing: true }),
  ).toBe(true);
  expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  for (const event of [
    { key: "1", isComposing: true },
    { key: "1", metaKey: true },
    { key: "1", ctrlKey: true },
    { key: "1", altKey: true },
    { key: "1", shiftKey: true },
    { key: "0" },
    { key: "9" },
  ])
    expect(fireEvent.keyDown(document.activeElement!, event)).toBe(true);
  expect(screen.getByRole("dialog", { name: "切换项目" })).toBeDefined();
  expect(screen.queryByRole("region", { name: "Pi 对话" })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(fireEvent.keyDown(window, { key: "1" })).toBe(true);
});

it("项目名称表单打开时不拦截 M-e 或数字输入", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
  const input = await screen.findByRole("textbox", { name: "项目名称" });
  expect(fireEvent.keyDown(input, { key: "e", metaKey: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: "1" })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
});
it("原生目录选择后保存名称，首页创建不自动启动", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
  const input = await screen.findByRole("textbox", { name: "项目名称" });
  fireEvent.change(input, { target: { value: "Gamma" } });
  fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
  await waitFor(() => expect(fixtures.add).toHaveBeenCalledWith("/c", "Gamma"));
  expect(screen.queryByRole("region", { name: "Pi 对话" })).toBeNull();
});
it.each([
  ["Ctrl+B", { ctrlKey: true }],
  ["Command+B", { metaKey: true }],
])("%s 不被拦截，也不打开项目列表", async (_shortcut, modifiers) => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(fireEvent.keyDown(window, { key: "b", ...modifiers })).toBe(true);
  expect(screen.queryByRole("complementary", { name: "项目导航" })).toBeNull();
});

it("主题仅提供深浅色，默认浅色且不响应系统变化，手动选择会持久化", async () => {
  systemDark = true;
  const first = render(<App />);
  const root = document.documentElement;
  expect(root.dataset.theme).toBe("light");
  expect(screen.queryByRole("option", { name: "跟随系统" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "主题外观" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "切换为深色" }));
  expect(root.dataset.theme).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "切换为浅色" }));
  expect(root.dataset.theme).toBe("light");
  setSystemDark(false);
  expect(root.dataset.theme).toBe("light");

  selectTheme("dark");
  setSystemDark(true);
  setSystemDark(false);
  expect(root.dataset.theme).toBe("dark");
  first.unmount();

  render(<App />);
  expect(root.dataset.theme).toBe("dark");
  expect(screen.getByRole("button", { name: "切换为浅色" })).toBeDefined();
  selectTheme("light");
  setSystemDark(true);
  expect(root.dataset.theme).toBe("light");
  setSystemDark(false);
  expect(root.dataset.theme).toBe("light");
  await screen.findByRole("heading", { name: "Alpha" });
});
it.each(["system", "invalid"])("旧主题设置 %s 回退为浅色", async (value) => {
  localStorage.setItem("lure.theme", value);
  systemDark = true;
  render(<App />);
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(screen.getByRole("button", { name: "切换为深色" })).toBeDefined();
  await screen.findByRole("heading", { name: "Alpha" });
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
it("项目直接打开 RPC 对话，重进复用，关闭后可重新打开", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  const terminal = screen.getByRole("region", { name: "Pi 对话" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Lure" }));
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBe(terminal);
  fireEvent.click(screen.getByRole("button", { name: "关闭对话并返回首页" }));
  await screen.findByRole("heading", { name: "Alpha" });
  expect(document.body.contains(terminal)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  expect(screen.getByRole("region", { name: "Pi 对话" })).not.toBe(terminal);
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

it("列表视图和名称排序直接打开 RPC 对话", async () => {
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
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBeDefined();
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

it("悬浮列表为当前和后台运行的项目显示文字徽标，并随进程状态更新", async () => {
  const projects = [...fixtures.projects, { name: "Gamma", path: "/c" }];
  fixtures.list.mockResolvedValueOnce(projects);
  fixtures.chatStart.mockImplementation(async (_id, _path, receive) => {
    receive({ kind: "started" });
  });
  render(<App />);
  for (const name of ["Beta", "Alpha"]) {
    fireEvent.click(screen.getByRole("button", { name: "项目首页" }));
    fireEvent.click(
      await screen.findByRole("button", { name: `打开项目 ${name}` }),
    );
    await waitFor(() =>
      expect(fixtures.chatStart).toHaveBeenCalledWith(
        expect.anything(),
        name === "Alpha" ? "/a" : "/b",
        expect.any(Function),
      ),
    );
  }

  fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  const navigation = screen.getByRole("navigation", { name: "项目列表导航" });
  const [current, background, closed] =
    within(navigation).getAllByRole("button");
  expect(current.getAttribute("aria-current")).toBe("page");
  expect(background.hasAttribute("aria-current")).toBe(false);
  expect(within(current).getByText("运行中")).toBeDefined();
  expect(within(background).getByText("运行中")).toBeDefined();
  expect(closed.textContent).toBe("Gamma");
  expect(
    within(navigation).getByRole("button", {
      name: "Gamma",
      description: "未打开",
    }),
  ).toBe(closed);

  const receive = fixtures.chatStart.mock.calls[0][2];
  act(() => receive({ kind: "rpc", record: { type: "agent_start" } }));
  expect(within(background).getByText("工作中")).toBeDefined();
  act(() => receive({ kind: "exited", code: 1 }));
  expect(background.textContent).toBe("Beta");
  expect(within(current).getByText("运行中")).toBeDefined();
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

it("从悬浮列表选项目后收起浮层并直接打开 RPC 对话", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.mouseEnter(screen.getByRole("button", { name: "切换侧栏" }));
  const panel = screen.getByRole("complementary", { name: "项目导航" });
  fireEvent.click(within(panel).getByRole("button", { name: /Alpha/ }));
  expect(screen.queryByRole("complementary", { name: "项目导航" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBeDefined();
});

it("工作区创建项目后直接进入新终端，原终端继续保留", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(screen.queryByText(/对话模式/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  const original = screen.getByRole("region", { name: "Pi 对话" });
  fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
  await screen.findByRole("textbox", { name: "项目名称" });
  fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
  await screen.findByRole("region", { name: "Pi 对话" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.contains(original)).toBe(true);
  expect(original.getAttribute("aria-hidden") === "true").toBe(true);
});

it("RPC 回收失败时保留工作区和历史，不返回首页或创建新进程", async () => {
  fixtures.chatStop.mockRejectedValueOnce(new Error("RPC 回收未确认"));
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  const pane = screen.getByRole("region", { name: "Pi 对话" });
  fireEvent.click(screen.getByRole("button", { name: "关闭对话并返回首页" }));
  expect(
    (await screen.findAllByRole("alert")).some((alert) =>
      alert.textContent?.includes("RPC 回收未确认"),
    ),
  ).toBe(true);
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBe(pane);
  expect(
    screen.getByRole("complementary", { name: "当前项目历史对话" }),
  ).toBeDefined();
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
});

it("关闭等待 RPC 回收且禁止重复操作，确认后才可重新打开", async () => {
  let cleaned!: () => void;
  fixtures.chatStop.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        cleaned = resolve;
      }),
  );
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  const pane = screen.getByRole("region", { name: "Pi 对话" });
  for (let i = 0; i < 5; i++)
    fireEvent.click(screen.getByRole("button", { name: "关闭对话并返回首页" }));
  await waitFor(() => expect(fixtures.chatStop).toHaveBeenCalledTimes(1));
  expect(document.body.contains(pane)).toBe(true);
  await act(async () => cleaned());
  expect(document.body.contains(pane)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  expect(fixtures.chatStart).toHaveBeenCalledTimes(2);
});

it("主题切换保留 RPC 工作区和进程", async () => {
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  const pane = screen.getByRole("region", { name: "Pi 对话" });
  selectTheme("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  selectTheme("light");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBe(pane);
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("M-e 弹框独立于侧栏，鼠标移出不关闭，悬停选中后 Enter 打开", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  const dialog = screen.getByRole("dialog", { name: "切换项目" });
  expect(document.querySelector(".app-main")?.contains(dialog)).toBe(false);
  expect(
    screen
      .getByRole("button", { name: "切换侧栏", hidden: true })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  const beta = within(dialog).getByRole("button", { name: /Beta/ });
  fireEvent.mouseMove(beta);
  expect(beta.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(beta);
  fireEvent.mouseLeave(dialog);
  expect(screen.getByRole("dialog", { name: "切换项目" })).toBe(dialog);
  expect(fireEvent.keyDown(beta, { key: "Enter" })).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBeDefined();
});

it("项目弹框上下键移动选中项，Enter 打开，重新唤出选中当前项目", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  const dialog = screen.getByRole("dialog", { name: "切换项目" });
  const alpha = within(dialog).getByRole("button", { name: /Alpha/ });
  const beta = within(dialog).getByRole("button", { name: /Beta/ });
  expect(document.activeElement).toBe(alpha);
  fireEvent.keyDown(alpha, { key: "ArrowUp" });
  expect(document.activeElement).toBe(beta);
  fireEvent.keyDown(beta, { key: "ArrowDown" });
  expect(document.activeElement).toBe(alpha);
  fireEvent.keyDown(alpha, { key: "ArrowDown" });
  expect(document.activeElement).toBe(beta);
  fireEvent.keyDown(beta, { key: "Enter" });
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBeDefined();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  expect(document.activeElement?.textContent).toContain("Beta");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([
  { ctrlKey: true },
  { altKey: true },
  { ctrlKey: true, metaKey: true },
  { metaKey: true, altKey: true },
  { metaKey: true, shiftKey: true },
])("项目切换仅响应 M-e，不拦截其他修饰组合 %j", async (modifier) => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(fireEvent.keyDown(window, { key: "e", ...modifier })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  expect(screen.getByRole("dialog", { name: "切换项目" })).toBeDefined();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
});

it("打开项目直接启动 RPC 并显示历史，不提供模式切换", async () => {
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  expect(
    screen.getByRole("complementary", { name: "当前项目历史对话" }),
  ).toBeDefined();
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("group", { name: "工作区模式" })).toBeNull();
});
