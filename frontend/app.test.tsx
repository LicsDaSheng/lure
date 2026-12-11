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
  listDrafts: vi.fn(),
  loadDraft: vi.fn(),
  saveDraft: vi.fn(),
  sendDraft: vi.fn(),
  inspectDraft: vi.fn(),
  discardDraft: vi.fn(),
  closeAll: vi.fn(),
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
vi.mock("./lib/managed-chat-bridge", () => ({
  queryHistory: fixtures.history,
  closeChats: fixtures.closeAll,
  createManagedBridge: () => {
    let update = (_: { project: string; busy: boolean }[]) => {};
    const active = new Map<string, { project: string; busy: boolean }>();
    const receive = new Map<string, (event: any) => void>();
    const publish = () => update([...active.values()]);
    return {
      watch(callback: typeof update) {
        update = callback;
        publish();
        return () => {};
      },
      bridge: {
        managed: true,
        setView: () => 1,
        async start(
          id: string,
          path: string,
          sink: (event: any) => void,
          reference: string,
        ) {
          receive.set(id, sink);
          await fixtures.chatStart(
            id,
            path,
            (event: any) => {
              if (event.kind === "exited" || event.kind === "cleaned")
                active.delete(id);
              else if (
                event.kind === "rpc" &&
                event.record.type === "agent_start"
              )
                active.set(id, { project: path, busy: true });
              publish();
              sink(event);
            },
            reference,
          );
          active.set(id, { project: path, busy: false });
          publish();
          sink({ kind: "started" });
        },
        async send(id: string, command: { id: string; type: string }) {
          const data =
            command.type === "get_messages"
              ? { messages: [] }
              : { sessionId: id };
          receive.get(id)?.({
            kind: "rpc",
            record: {
              type: "response",
              id: command.id,
              command: command.type,
              success: true,
              data,
            },
          });
        },
        async stop(id: string) {
          await fixtures.chatStop(id);
          active.delete(id);
          publish();
        },
      },
    };
  },
}));
vi.mock("./lib/local-drafts", () => ({
  listDrafts: fixtures.listDrafts,
  loadDraft: fixtures.loadDraft,
  saveDraft: fixtures.saveDraft,
  sendDraft: fixtures.sendDraft,
  inspectDraft: fixtures.inspectDraft,
  discardDraft: fixtures.discardDraft,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: fixtures.open,
  ask: vi.fn(async () => true),
}));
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
  fixtures.listDrafts.mockReset().mockResolvedValue([]);
  fixtures.loadDraft.mockReset().mockImplementation(async (_path, id) => ({
    id,
    version: 0,
    text: "",
    images: [],
    status: "editing",
  }));
  fixtures.saveDraft
    .mockReset()
    .mockImplementation(async (_path, id, version, text) => ({
      id,
      version: version + 1,
      text,
      images: [],
      status: "editing",
    }));
  fixtures.sendDraft.mockReset().mockResolvedValue(undefined);
  fixtures.inspectDraft.mockReset().mockResolvedValue(null);
  fixtures.discardDraft.mockReset().mockResolvedValue(undefined);
  fixtures.chatStart.mockReset().mockResolvedValue(undefined);
  fixtures.chatStop.mockReset().mockResolvedValue(undefined);
  fixtures.closeAll.mockReset().mockResolvedValue(undefined);
  fixtures.proxy.mockResolvedValue(undefined);
  fixtures.list.mockResolvedValue(fixtures.projects);
  fixtures.history.mockImplementation(async (path: string) => ({
    sessions: [
      {
        id: "saved",
        reference: `${path}:saved`,
        cwd: path,
        name: "已保存对话",
        summary: "",
        created: "",
        modified: 0,
        messageCount: 0,
      },
    ],
    skipped: 0,
  }));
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
async function enterSaved() {
  fireEvent.click(
    await screen.findByRole("button", { name: "进入 已保存对话" }),
  );
  await screen.findByRole("region", { name: "Pi 对话" });
}

it("Escape 先关闭 Git 详情，再将焦点还给输入框", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  await enterSaved();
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

it("代理默认关闭，切换时回收全部进程后设置代理", async () => {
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
  fixtures.closeAll.mockRejectedValue(new Error("回收失败"));
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Alpha",
    ),
  );
  await enterSaved();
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

it("切换代理先回收所有会话，且不自动重建后台连接", async () => {
  const events: string[] = [];
  fixtures.chatStart.mockImplementation(async (_id, path) => {
    events.push(`start:${path}`);
  });
  fixtures.closeAll.mockImplementation(async () => {
    events.push("stop-all");
  });
  fixtures.proxy.mockImplementation(async () => {
    events.push("proxy");
  });
  render(<App />);
  for (const name of ["Alpha", "Beta"]) {
    fireEvent.click(screen.getByRole("button", { name: "项目首页" }));
    fireEvent.click(
      await screen.findByRole("button", { name: `打开项目 ${name}` }),
    );
    await enterSaved();
  }
  fireEvent.click(screen.getByRole("button", { name: "开启代理" }));
  await waitFor(() =>
    expect(events).toEqual(["start:/a", "start:/b", "stop-all", "proxy"]),
  );
});

it("切换项目和返回首页立即卸载正文但不停止后台进程", async () => {
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  await enterSaved();
  const old = screen.getByRole("region", { name: "Pi 对话" });
  fireEvent.click(screen.getByRole("button", { name: "切换侧栏" }));
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "项目列表导航" })).getByText(
      "Beta",
    ),
  );
  expect(document.body.contains(old)).toBe(false);
  expect(screen.queryByRole("region", { name: "Pi 对话" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Lure" }));
  expect(screen.getByRole("group", { name: "项目视图" })).toBeDefined();
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("M-e 仅对运行中项目编号，返回时重新挂载正文并复用进程", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(fireEvent.keyDown(window, { key: "e", metaKey: true })).toBe(false);
  const panel = screen.getByRole("dialog", { name: "切换项目" });
  expect(panel.querySelectorAll("kbd")).toHaveLength(0);
  expect(fireEvent.keyDown(document.activeElement!, { key: "1" })).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  await enterSaved();
  const old = screen.getByRole("region", { name: "Pi 对话" });
  await waitFor(() => expect(fixtures.chatStart).toHaveBeenCalledTimes(1));
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "切换项目" })).getByRole(
      "button",
      { name: /Beta/ },
    ),
  );
  expect(screen.queryByRole("region", { name: "Pi 对话" })).toBeNull();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  fireEvent.keyDown(document.activeElement!, { key: "1" });
  expect(screen.getByRole("region", { name: "Pi 对话" })).not.toBe(old);
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("分组内按登记顺序，不受首页名称排序影响", async () => {
  fixtures.list.mockResolvedValueOnce([...fixtures.projects].reverse());
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.change(screen.getByRole("combobox", { name: "项目排序" }), {
    target: { value: "name" },
  });
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  expect(
    within(screen.getByRole("dialog", { name: "切换项目" })).getAllByRole(
      "button",
      { name: /Alpha|Beta/ },
    )[0].textContent,
  ).toContain("Beta");
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  expect(screen.getByRole("region", { name: "项目工作区" })).toBeDefined();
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
it("项目历史离线可读，关闭会话后仍留在项目历史", async () => {
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  await screen.findByRole("button", { name: "进入 已保存对话" });
  expect(fixtures.chatStart).not.toHaveBeenCalled();
  await enterSaved();
  fireEvent.click(screen.getByRole("button", { name: "关闭会话" }));
  await screen.findByRole("region", { name: "项目工作区" });
  await enterSaved();
  expect(fixtures.chatStart).toHaveBeenCalledTimes(2);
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

it("列表视图和名称排序打开项目历史", async () => {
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
  expect(screen.getByRole("region", { name: "项目工作区" })).toBeDefined();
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
    await enterSaved();
    await waitFor(() =>
      expect(fixtures.chatStart).toHaveBeenCalledWith(
        expect.anything(),
        name === "Alpha" ? "/a" : "/b",
        expect.any(Function),
        expect.stringContaining("saved"),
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

it("从悬浮列表选项目后收起浮层并打开项目历史", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  fireEvent.mouseEnter(screen.getByRole("button", { name: "切换侧栏" }));
  const panel = screen.getByRole("complementary", { name: "项目导航" });
  fireEvent.click(within(panel).getByRole("button", { name: /Alpha/ }));
  expect(screen.queryByRole("complementary", { name: "项目导航" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "项目工作区" })).toBeDefined();
});

it("工作区创建项目后展示新项目历史，原进程不停止", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha" });
  expect(screen.queryByText(/对话模式/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "打开项目 Alpha" }));
  await enterSaved();
  const original = screen.getByRole("region", { name: "Pi 对话" });
  fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
  await screen.findByRole("textbox", { name: "项目名称" });
  fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
  await screen.findByRole("region", { name: "项目工作区" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.contains(original)).toBe(false);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("RPC 回收失败时保留工作区和历史，不返回首页或创建新进程", async () => {
  fixtures.chatStop.mockRejectedValueOnce(new Error("RPC 回收未确认"));
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  await enterSaved();
  const pane = screen.getByRole("region", { name: "Pi 对话" });
  fireEvent.click(screen.getByRole("button", { name: "关闭会话" }));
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
  await enterSaved();
  const pane = screen.getByRole("region", { name: "Pi 对话" });
  for (let i = 0; i < 5; i++)
    fireEvent.click(screen.getByRole("button", { name: "关闭会话" }));
  await waitFor(() => expect(fixtures.chatStop).toHaveBeenCalledTimes(1));
  expect(document.body.contains(pane)).toBe(true);
  await act(async () => cleaned());
  expect(document.body.contains(pane)).toBe(false);
  await enterSaved();
  expect(fixtures.chatStart).toHaveBeenCalledTimes(2);
});

it("主题切换保留 RPC 工作区和进程", async () => {
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  await enterSaved();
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
  expect(screen.getByRole("region", { name: "项目工作区" })).toBeDefined();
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
  expect(screen.getByRole("region", { name: "项目工作区" })).toBeDefined();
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

it("首次打开不启动 RPC，并提供新建会话入口", async () => {
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  expect(
    screen.getByRole("complementary", { name: "当前项目历史对话" }),
  ).toBeDefined();
  await screen.findByRole("button", { name: "进入 已保存对话" });
  expect(fixtures.chatStart).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "新建会话" })).toBeDefined();
  expect(screen.queryByRole("group", { name: "工作区模式" })).toBeNull();
});

it("同项目可切换两条独立会话，草稿不串线且原进程不停", async () => {
  fixtures.history.mockResolvedValue({
    sessions: ["A", "B"].map((id) => ({
      id,
      reference: `ref-${id}`,
      cwd: "/a",
      name: id,
      summary: "",
      created: "",
      modified: 0,
      messageCount: 0,
    })),
    skipped: 0,
  });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "进入 A" }));
  const first = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  fireEvent.change(first, { target: { value: "A 的草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "进入 B" }));
  const second = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  expect(second).not.toBe(first);
  expect((second as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(second, { target: { value: "B 的草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "进入 A" }));
  expect(
    (
      screen.getByRole("textbox", {
        name: "发送给 Pi 的消息",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("A 的草稿");
  expect(
    fixtures.chatStart.mock.calls.map(([, path, , reference]) => [
      path,
      reference,
    ]),
  ).toEqual([
    ["/a", "ref-A"],
    ["/a", "ref-B"],
  ]);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("新建会话只打开草稿，首次提交前保存输入并且连点只提交一次", async () => {
  let complete!: () => void;
  fixtures.sendDraft.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  await screen.findByRole("region", { name: "新建会话草稿" });
  expect(fixtures.chatStart).not.toHaveBeenCalled();
  expect(fixtures.saveDraft).not.toHaveBeenCalled();
  const input = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.change(input, { target: { value: "新任务内容" } });
  await waitFor(() =>
    expect(fixtures.saveDraft).toHaveBeenCalledWith(
      "/a",
      expect.any(String),
      0,
      "新任务内容",
    ),
  );
  const send = screen.getByRole("button", { name: "发送" });
  fireEvent.click(send);
  fireEvent.click(send);
  await waitFor(() => expect(fixtures.sendDraft).toHaveBeenCalledTimes(1));
  expect(fixtures.sendDraft).toHaveBeenCalledWith("/a", expect.any(String), 1);
  const discard = screen.getByRole<HTMLButtonElement>("button", {
    name: "放弃草稿：新会话",
  });
  expect(discard.disabled).toBe(true);
  fireEvent.click(discard);
  expect(fixtures.discardDraft).not.toHaveBeenCalled();
  await act(async () => complete());
});

it("重新打开项目可以进入持久化草稿，送达待核对时不自动发送", async () => {
  fixtures.listDrafts.mockResolvedValue([
    { id: "existing-draft", title: "未确认内容", status: "pending" },
  ]);
  fixtures.loadDraft.mockResolvedValue({
    id: "existing-draft",
    version: 2,
    text: "未确认内容",
    images: [],
    status: "pending",
  });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "未确认内容 送达待核对" }),
  );
  const input = await screen.findByDisplayValue("未确认内容");
  expect(input.hasAttribute("readonly")).toBe(true);
  expect(fixtures.sendDraft).not.toHaveBeenCalled();
  expect(fixtures.chatStart).not.toHaveBeenCalled();
});

it("加载草稿状态失败时可重试，加载成功后恢复输入", async () => {
  fixtures.loadDraft.mockResolvedValueOnce({
    id: "missing-status",
    version: 0,
    text: "",
    images: [],
  });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "新建会话" }));
  const retry = await screen.findByRole("button", { name: "重试加载" });
  const input = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  expect(input.hasAttribute("readonly")).toBe(true);
  fireEvent.click(retry);
  await waitFor(() => expect(input.hasAttribute("readonly")).toBe(false));
  fireEvent.change(input, { target: { value: "恢复后输入" } });
  await waitFor(() =>
    expect(fixtures.saveDraft).toHaveBeenCalledWith(
      "/a",
      expect.any(String),
      0,
      "恢复后输入",
    ),
  );
});

it("项目工作区不提供关闭项目，仍可关闭当前会话", async () => {
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  expect(screen.queryByRole("button", { name: "关闭项目" })).toBeNull();
  await enterSaved();
  expect(screen.queryByRole("button", { name: "关闭项目" })).toBeNull();
  expect(screen.getByRole("button", { name: "关闭会话" })).toBeDefined();
});

it("从侧栏放弃正在编辑的草稿，等待写入结束后删除最新版本", async () => {
  fixtures.listDrafts.mockResolvedValue([
    { id: "draft-a", title: "草稿甲", status: "editing" },
  ]);
  let finishSave!: () => void;
  fixtures.saveDraft.mockImplementation(
    (_path, id, version, text) =>
      new Promise((resolve) => {
        finishSave = () => {
          const saved = {
            id,
            version: version + 1,
            text,
            images: [],
            status: "editing",
          };
          fixtures.loadDraft.mockResolvedValue(saved);
          resolve(saved);
        };
      }),
  );
  fixtures.discardDraft.mockImplementation(async () => {
    fixtures.listDrafts.mockResolvedValue([]);
  });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  const row = (
    await screen.findByRole("button", { name: /草稿甲 本地草稿/ })
  ).closest("li")!;
  fireEvent.click(within(row).getByRole("button", { name: /草稿甲 本地草稿/ }));
  const pane = screen.getByRole("region", { name: "新建会话草稿" });
  expect(
    within(pane).queryByRole("button", { name: /放弃草稿|关闭项目/ }),
  ).toBeNull();
  const input = within(pane).getByRole("textbox", { name: "发送给 Pi 的消息" });
  await waitFor(() => expect(input.hasAttribute("readonly")).toBe(false));
  fireEvent.change(input, { target: { value: "刚写的内容" } });
  fireEvent.click(
    within(row).getByRole("button", { name: "放弃草稿：草稿甲" }),
  );
  expect(fixtures.discardDraft).not.toHaveBeenCalled();
  expect(input.hasAttribute("readonly")).toBe(true);
  await act(async () => finishSave());
  expect(fixtures.discardDraft).toHaveBeenCalledExactlyOnceWith(
    "/a",
    "draft-a",
    1,
  );
  expect(screen.getByRole("region", { name: "项目工作区" })).toBeDefined();
  expect(screen.queryByText("草稿甲")).toBeNull();
});

it("可放弃未打开的草稿，不打断当前会话；送达待核对草稿不可放弃", async () => {
  const pending = { id: "draft-b", title: "待核对内容", status: "pending" };
  fixtures.listDrafts.mockResolvedValue([
    { id: "draft-a", title: "草稿甲", status: "editing" },
    pending,
  ]);
  fixtures.discardDraft.mockImplementation(async () => {
    fixtures.listDrafts.mockResolvedValue([pending]);
  });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  await enterSaved();
  const pane = screen.getByRole("region", { name: "Pi 对话" });
  expect(
    (
      await screen.findByRole<HTMLButtonElement>("button", {
        name: "放弃草稿：待核对内容",
      })
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "放弃草稿：草稿甲" }));
  await waitFor(() => expect(screen.queryByText("草稿甲")).toBeNull());
  expect(fixtures.discardDraft).toHaveBeenCalledExactlyOnceWith(
    "/a",
    "draft-a",
    0,
  );
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBe(pane);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("放弃草稿失败时保留草稿条目与当前输入，可重试", async () => {
  fixtures.listDrafts.mockResolvedValue([
    { id: "draft-a", title: "草稿甲", status: "editing" },
  ]);
  fixtures.loadDraft.mockResolvedValue({
    id: "draft-a",
    version: 3,
    text: "草稿甲",
    images: [],
    status: "editing",
  });
  fixtures.discardDraft.mockRejectedValueOnce(new Error("磁盘不可写"));
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "打开项目 Alpha" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "草稿甲 本地草稿" }),
  );
  const input = await screen.findByDisplayValue("草稿甲");
  const discard = screen.getByRole<HTMLButtonElement>("button", {
    name: "放弃草稿：草稿甲",
  });
  fireEvent.click(discard);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "磁盘不可写",
  );
  expect(screen.getByDisplayValue("草稿甲")).toBe(input);
  expect(discard.disabled).toBe(false);
});
