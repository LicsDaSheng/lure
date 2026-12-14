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
import type { ActiveRun } from "./lib/managed-chat-bridge";

function savedSession(path: string, name = "已保存对话", id = "saved") {
  return {
    id,
    reference: `${path}:${id}`,
    cwd: path,
    name,
    summary: "",
    created: "",
    modified: 0,
    messageCount: 0,
  };
}

const fixtures = vi.hoisted(() => ({
  projects: [
    { name: "Alpha", path: "/a" },
    { name: "Beta", path: "/b" },
  ],
  list: vi.fn(),
  history: vi.fn(),
  chatStart: vi.fn(),
  chatStop: vi.fn(),
  initialRuns: vi.fn<() => ActiveRun[]>(),
  watchRuns: vi.fn<(callback: (runs: ActiveRun[]) => void) => void>(),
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
    let update = (_: ActiveRun[]) => {};
    const active = new Map(fixtures.initialRuns().map((run) => [run.id, run]));
    const receive = new Map<string, (event: any) => void>();
    const publish = () => update([...active.values()]);
    return {
      watch(callback: typeof update) {
        update = callback;
        fixtures.watchRuns((runs) => {
          active.clear();
          for (const run of runs) active.set(run.id, run);
          publish();
        });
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
                ["agent_start", "agent_settled"].includes(event.record.type)
              ) {
                const run = active.get(id);
                if (run)
                  active.set(id, {
                    ...run,
                    busy: event.record.type === "agent_start",
                  });
              }
              publish();
              sink(event);
            },
            reference,
          );
          if (
            ![...active.values()].some(
              (run) => run.project === path && run.reference === reference,
            )
          )
            active.set(id, {
              id,
              project: path,
              reference,
              busy: false,
              ready: true,
              isDraft: false,
              title: "已保存对话",
            });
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
  fixtures.initialRuns.mockReturnValue([]);
  fixtures.closeAll.mockReset().mockResolvedValue(undefined);
  fixtures.proxy.mockResolvedValue(undefined);
  fixtures.list.mockResolvedValue(fixtures.projects);
  fixtures.history.mockImplementation(async (path: string) => ({
    sessions: [savedSession(path)],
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
const projectButton = (name: string) => screen.findByRole("button", { name });
async function openProject(name: string) {
  fireEvent.click(await projectButton(name));
}
const main = () => within(screen.getByRole("main"));

async function enterSaved() {
  fireEvent.click(
    await screen.findByRole("button", { name: "进入 已保存对话" }),
  );
  await screen.findByRole("region", { name: "Pi 对话" });
}

it("Escape 先关闭 Git 详情，再将焦点还给输入框", async () => {
  render(<App />);
  await projectButton("Alpha");
  await openProject("Alpha");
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
  await projectButton("Alpha");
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
  await openProject("Alpha");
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
    await openProject(name);
    await enterSaved();
  }
  fireEvent.click(screen.getByRole("button", { name: "开启代理" }));
  await waitFor(() =>
    expect(events).toEqual(["start:/a", "start:/b", "stop-all", "proxy"]),
  );
});

it("返回项目释放正文，不停止连接；重进同一会话时复用", async () => {
  render(<App />);
  await openProject("Alpha");
  await enterSaved();
  const old = screen.getByRole("region", { name: "Pi 对话" });
  const start = main().getByRole("button", { name: "返回项目 Alpha" });
  fireEvent.click(start);
  expect(document.body.contains(old)).toBe(false);
  expect(main().getByRole("heading", { name: "Alpha" })).toBeDefined();
  await enterSaved();
  expect(screen.getByRole("region", { name: "Pi 对话" })).not.toBe(old);
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("M-e 仅对运行中项目编号，定位项目不隐式进入上次会话", async () => {
  render(<App />);
  await projectButton("Alpha");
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
  expect(main().getByRole("heading", { name: "Alpha" })).toBeDefined();
  expect(main().queryByRole("region", { name: "Pi 对话" })).toBeNull();
  await enterSaved();
  expect(screen.getByRole("region", { name: "Pi 对话" })).not.toBe(old);
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("侧栏和快捷切换器在分组内按登记顺序展示项目", async () => {
  fixtures.list.mockResolvedValueOnce([...fixtures.projects].reverse());
  render(<App />);
  await projectButton("Alpha");
  expect(
    within(screen.getByRole("list", { name: "项目列表" }))
      .getAllByRole("button", { expanded: false })
      .map((row) => row.textContent),
  ).toEqual(["Beta", "Alpha"]);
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
  await projectButton("Alpha");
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

it("目录选择只打开一次，期间不接管桌面快捷键，取消不登记", async () => {
  let cancel!: (path: null) => void;
  fixtures.open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        cancel = resolve;
      }),
  );
  render(<App />);
  await projectButton("Alpha");
  const add = screen.getByRole<HTMLButtonElement>("button", {
    name: "添加项目",
  });
  fireEvent.click(add);
  fireEvent.click(add);
  expect(fixtures.open).toHaveBeenCalledTimes(1);
  expect(fireEvent.keyDown(window, { key: "e", metaKey: true })).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => cancel(null));
  expect(add.disabled).toBe(false);
  expect(fixtures.add).not.toHaveBeenCalled();
});

it("首次仅需选择目录即可进入项目，随后可直接输入，不启动 Pi", async () => {
  fixtures.list.mockResolvedValueOnce([]);
  fixtures.add.mockResolvedValueOnce([{ name: "Gamma", path: "/c" }]);
  render(<App />);
  expect(screen.getAllByRole("main")).toHaveLength(1);
  const chooser = await main().findByRole("button", { name: "选择项目目录" });
  fireEvent.click(chooser);
  await main().findByRole("heading", { name: "Gamma" });
  expect(fixtures.add).toHaveBeenCalledExactlyOnceWith("/c", "");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Gamma", expanded: true }),
  ).toBeDefined();
  expect(fixtures.chatStart).not.toHaveBeenCalled();
  fireEvent.click(main().getByRole("button", { name: "新建会话" }));
  const input = await main().findByRole("textbox", {
    name: "发送给 Pi 的消息",
  });
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(fixtures.chatStart).not.toHaveBeenCalled();
});

it.each([
  ["Ctrl+B", { ctrlKey: true }],
  ["Command+B", { metaKey: true }],
])("%s 不被拦截，也不打开项目切换弹框", async (_shortcut, modifiers) => {
  render(<App />);
  await projectButton("Alpha");
  expect(fireEvent.keyDown(window, { key: "b", ...modifiers })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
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
  await projectButton("Alpha");
});
it.each(["system", "invalid"])("旧主题设置 %s 回退为浅色", async (value) => {
  localStorage.setItem("lure.theme", value);
  systemDark = true;
  render(<App />);
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(screen.getByRole("button", { name: "切换为深色" })).toBeDefined();
  await projectButton("Alpha");
});
it("项目读取失败显示就地重试，不把错误当成首次使用", async () => {
  fixtures.list.mockRejectedValueOnce(new Error("列表读取失败"));
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "列表读取失败",
  );
  expect(main().queryByRole("button", { name: "选择项目目录" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取项目" }));
  await projectButton("Alpha");
  expect(main().getByRole("heading", { name: "选择一个项目" })).toBeDefined();
});

it("登记失败不切走当前会话，可重试同一目录而无需再次打开选择器", async () => {
  fixtures.add.mockRejectedValueOnce(new Error("无法保存项目"));
  render(<App />);
  await openProject("Alpha");
  await enterSaved();
  const pane = main().getByRole("region", { name: "Pi 对话" });
  fireEvent.click(screen.getByRole("button", { name: "添加项目" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "无法保存项目",
  );
  expect(main().getByRole("region", { name: "Pi 对话" })).toBe(pane);
  expect(screen.queryByRole("button", { name: "Gamma" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试添加" }));
  await main().findByRole("heading", { name: "Gamma" });
  expect(fixtures.open).toHaveBeenCalledTimes(1);
  expect(fixtures.add.mock.calls).toEqual([
    ["/c", ""],
    ["/c", ""],
  ]);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("项目历史离线可读，关闭会话后仍留在项目历史", async () => {
  render(<App />);
  await openProject("Alpha");
  await screen.findByRole("button", { name: "进入 已保存对话" });
  expect(fixtures.chatStart).not.toHaveBeenCalled();
  await enterSaved();
  fireEvent.click(screen.getByRole("button", { name: "关闭会话" }));
  await screen.findByRole("region", { name: "项目工作区" });
  await enterSaved();
  expect(fixtures.chatStart).toHaveBeenCalledTimes(2);
});

it("只有一个工作台：项目仅在侧栏列出，展开项目就能开始或恢复", async () => {
  render(<App />);
  const alpha = await projectButton("Alpha");
  expect(main().getByRole("heading", { name: "选择一个项目" })).toBeDefined();
  expect(main().queryByText("Alpha")).toBeNull();
  expect(screen.queryByRole("button", { name: "项目首页" })).toBeNull();
  expect(screen.queryByRole("button", { name: "网格视图" })).toBeNull();
  fireEvent.click(alpha);
  expect(main().getByRole("heading", { name: "Alpha" })).toBeDefined();
  expect(main().getByRole("button", { name: "新建会话" })).toBeDefined();
  await within(alpha.closest("li")!).findByRole("button", {
    name: "进入 已保存对话",
  });
  expect(fixtures.chatStart).not.toHaveBeenCalled();
});

it("仅有一个登记项目时直接显示该项目，无需先选择，也不启动 Pi", async () => {
  fixtures.list.mockResolvedValueOnce([fixtures.projects[0]]);
  render(<App />);
  await main().findByRole("heading", { name: "Alpha" });
  expect(
    screen.getByRole("button", { name: "Alpha", expanded: true }),
  ).toBeDefined();
  await screen.findByRole("button", { name: "进入 已保存对话" });
  expect(fixtures.chatStart).not.toHaveBeenCalled();
});

it("在项目行可直接新建目标项目的草稿，不需要先展开或停止原会话", async () => {
  render(<App />);
  await openProject("Alpha");
  await enterSaved();
  await projectButton("Beta");
  fireEvent.click(screen.getByRole("button", { name: "在 Beta 新建会话" }));
  const pane = await main().findByRole("region", { name: "新建会话草稿" });
  expect(
    within(pane).getByRole("button", { name: "返回项目 Beta" }),
  ).toBeDefined();
  expect(fixtures.loadDraft).toHaveBeenCalledWith("/b", expect.any(String));
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("会话侧栏上方是执行列表，下方项目按需展开并可收起", async () => {
  fixtures.history.mockImplementation(async (path: string) => ({
    sessions: [savedSession(path, path === "/a" ? "甲的历史" : "乙的历史")],
    skipped: 0,
  }));
  render(<App />);
  const sidebar = screen.getByRole("complementary", { name: "会话列表" });
  expect(
    within(sidebar)
      .getAllByRole("heading")
      .map((heading) => heading.textContent),
  ).toEqual(["会话", "正在执行", "项目"]);
  expect(within(sidebar).getByText("暂无正在执行的会话")).toBeDefined();
  const projects = await within(sidebar).findByRole("list", {
    name: "项目列表",
  });
  const alpha = within(projects).getByRole("button", {
    name: "Alpha",
    expanded: false,
  });
  const beta = within(projects).getByRole("button", {
    name: "Beta",
    expanded: false,
  });
  expect(fixtures.history).not.toHaveBeenCalled();
  expect(fixtures.listDrafts).not.toHaveBeenCalled();

  fireEvent.click(alpha);
  expect(alpha.getAttribute("aria-expanded")).toBe("true");
  expect(
    await within(alpha.closest("li")!).findByRole("button", {
      name: "进入 甲的历史",
    }),
  ).toBeDefined();
  expect(within(sidebar).queryByRole("searchbox")).toBeNull();
  expect(fixtures.history).toHaveBeenCalledExactlyOnceWith("/a", undefined);
  fireEvent.click(beta);
  expect(alpha.getAttribute("aria-expanded")).toBe("false");
  expect(
    within(projects).queryByRole("button", { name: "进入 甲的历史" }),
  ).toBeNull();
  expect(
    await within(beta.closest("li")!).findByRole("button", {
      name: "进入 乙的历史",
    }),
  ).toBeDefined();
  fireEvent.click(beta);
  expect(beta.getAttribute("aria-expanded")).toBe("false");
  expect(
    within(projects).queryByRole("button", { name: "进入 乙的历史" }),
  ).toBeNull();
  expect(fixtures.chatStart).not.toHaveBeenCalled();
});

it("查看另一项目历史不切换当前对话；选择历史后才进入对应项目", async () => {
  render(<App />);
  await openProject("Alpha");
  await enterSaved();
  const pane = screen.getByRole("region", { name: "Pi 对话" });
  const beta = screen.getByRole("button", { name: "Beta", expanded: false });
  fireEvent.click(beta);
  const row = await within(beta.closest("li")!).findByRole("button", {
    name: "进入 已保存对话",
  });
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBe(pane);
  expect(
    within(pane).getByRole("button", { name: "返回项目 Alpha" }),
  ).toBeDefined();
  expect(
    within(pane).getByRole("heading", { name: "已保存对话" }),
  ).toBeDefined();
  expect(fixtures.chatStart).toHaveBeenCalledTimes(1);
  fireEvent.click(row);
  await waitFor(() =>
    expect(fixtures.chatStart).toHaveBeenLastCalledWith(
      expect.any(String),
      "/b",
      expect.any(Function),
      "/b:saved",
    ),
  );
  expect(document.body.contains(pane)).toBe(false);
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("执行列表展示跨项目的全部忙碌会话，排除空闲连接，并按目标引用进入", async () => {
  const runs: ActiveRun[] = [
    {
      id: "1",
      project: "/a",
      reference: "/a:first",
      title: "甲的第一项任务",
      busy: true,
      ready: true,
      isDraft: false,
    },
    {
      id: "2",
      project: "/a",
      reference: "/a:second",
      title: "甲的第二项任务",
      busy: true,
      ready: true,
      isDraft: false,
    },
    {
      id: "3",
      project: "/b",
      reference: "/b:third",
      title: "乙的任务",
      busy: true,
      ready: true,
      isDraft: false,
    },
    {
      id: "4",
      project: "/b",
      reference: "/b:idle",
      title: "乙的空闲会话",
      busy: false,
      ready: true,
      isDraft: false,
    },
  ];
  fixtures.initialRuns.mockReturnValue(runs);
  render(<App />);
  await projectButton("Beta");
  const execution = within(screen.getByRole("region", { name: "正在执行" }));
  expect(
    execution.getAllByRole("button").map((row) => row.textContent),
  ).toEqual(["甲的第一项任务Alpha", "甲的第二项任务Alpha", "乙的任务Beta"]);
  expect(fixtures.history).not.toHaveBeenCalled();
  fireEvent.click(execution.getByRole("button", { name: "乙的任务 Beta" }));
  await waitFor(() =>
    expect(fixtures.chatStart).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      "/b",
      expect.any(Function),
      "/b:third",
    ),
  );
  expect(
    execution.getByRole("button", { name: "乙的任务 Beta", current: true }),
  ).toBeDefined();

  const publish = fixtures.watchRuns.mock.lastCall![0];
  act(() => publish([{ ...runs[0], busy: false }, runs[1], runs[3]]));
  expect(
    execution.getAllByRole("button").map((row) => row.textContent),
  ).toEqual(["甲的第二项任务Alpha"]);
  expect(screen.getByRole("region", { name: "Pi 对话" })).toBeDefined();
  expect(fixtures.chatStop).not.toHaveBeenCalled();
});

it("项目列表读取失败仍能从执行列表进入无标题的后台会话", async () => {
  fixtures.list.mockRejectedValueOnce(new Error("列表读取失败"));
  fixtures.initialRuns.mockReturnValue([
    {
      id: "1",
      project: "/workspace/Alpha",
      reference: "running",
      title: "",
      busy: true,
      ready: true,
      isDraft: false,
    },
  ]);
  render(<App />);
  const execution = within(screen.getByRole("region", { name: "正在执行" }));
  await screen.findByRole("alert");
  fireEvent.click(execution.getByRole("button", { name: "未命名对话 Alpha" }));
  await screen.findByRole("region", { name: "Pi 对话" });
  expect(fixtures.chatStart).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    "/workspace/Alpha",
    expect.any(Function),
    "running",
  );
});

it("首次提交未确认时从执行列表回到原草稿，确认后刷新所展开的历史", async () => {
  const first: ActiveRun = {
    id: "1",
    project: "/a",
    reference: "first-draft",
    title: "首次任务",
    busy: true,
    ready: false,
    isDraft: true,
  };
  fixtures.initialRuns.mockReturnValue([first]);
  fixtures.history.mockResolvedValue({ sessions: [], skipped: 0 });
  fixtures.loadDraft.mockResolvedValue({
    id: first.reference,
    version: 1,
    text: "首次任务",
    images: [],
    status: "pending",
  });
  render(<App />);
  await projectButton("Alpha");
  const execution = within(screen.getByRole("region", { name: "正在执行" }));
  fireEvent.click(execution.getByRole("button", { name: "首次任务 Alpha" }));
  await screen.findByDisplayValue("首次任务");
  expect(fixtures.loadDraft).toHaveBeenCalledWith("/a", "first-draft");
  expect(fixtures.chatStart).not.toHaveBeenCalled();
  await screen.findByText("当前项目暂无历史对话");
  fireEvent.click(main().getByRole("button", { name: "返回项目 Alpha" }));

  const confirmed = savedSession("/a", "首次任务", "confirmed");
  fixtures.history.mockResolvedValue({ sessions: [confirmed], skipped: 0 });
  const publish = fixtures.watchRuns.mock.lastCall![0];
  act(() =>
    publish([
      { ...first, isDraft: false, ready: true, reference: confirmed.reference },
    ]),
  );
  await within(
    screen.getByRole("region", { name: "Alpha 的历史对话" }),
  ).findByRole("button", { name: "进入 首次任务" });
  fireEvent.click(execution.getByRole("button", { name: "首次任务 Alpha" }));
  await waitFor(() =>
    expect(fixtures.chatStart).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      "/a",
      expect.any(Function),
      confirmed.reference,
    ),
  );
});

it("切换展开项目时忽略旧查询；在同一项目下支持翻页、刷新和重试", async () => {
  let finishOld!: (result: unknown) => void;
  fixtures.history.mockImplementation((path: string, cursor?: string) => {
    if (path === "/a")
      return new Promise((resolve) => {
        finishOld = resolve;
      });
    return Promise.resolve(
      cursor
        ? { sessions: [savedSession(path, "较早历史")], skipped: 0 }
        : {
            sessions: [savedSession(path, "最近历史")],
            skipped: 0,
            nextCursor: "older",
          },
    );
  });
  render(<App />);
  const projects = within(
    screen.getByRole("complementary", { name: "会话列表" }),
  );
  fireEvent.click(await projects.findByRole("button", { name: "Alpha" }));
  await waitFor(() =>
    expect(fixtures.history).toHaveBeenCalledWith("/a", undefined),
  );
  fireEvent.click(projects.getByRole("button", { name: "Beta" }));
  const history = within(
    screen.getByRole("region", { name: "Beta 的历史对话" }),
  );
  await history.findByRole("button", { name: "进入 最近历史" });
  await act(async () =>
    finishOld({ sessions: [savedSession("/a", "过期历史")], skipped: 0 }),
  );
  expect(projects.queryByRole("button", { name: "进入 过期历史" })).toBeNull();
  fireEvent.click(history.getByRole("button", { name: "下一页" }));
  await history.findByRole("button", { name: "进入 较早历史" });
  expect(fixtures.history).toHaveBeenLastCalledWith("/b", "older");
  fireEvent.click(history.getByRole("button", { name: "上一页" }));
  await history.findByRole("button", { name: "进入 最近历史" });
  fixtures.history.mockRejectedValueOnce(new Error("暂时无法读取"));
  fireEvent.click(history.getByRole("button", { name: "刷新历史对话" }));
  expect((await history.findByRole("alert")).textContent).toContain(
    "暂时无法读取",
  );
  expect(history.getByRole("button", { name: "进入 最近历史" })).toBeDefined();
  expect(fixtures.history).toHaveBeenLastCalledWith("/b", undefined);
  fixtures.history.mockResolvedValueOnce({ sessions: [], skipped: 0 });
  fireEvent.click(history.getByRole("button", { name: "重试读取历史" }));
  expect(await history.findByText("当前项目暂无历史对话")).toBeDefined();
  expect(fixtures.chatStart).not.toHaveBeenCalled();
});

it("F6 从对话输入聚焦侧栏，Escape 返回输入而不收起项目", async () => {
  render(<App />);
  await openProject("Alpha");
  await enterSaved();
  const input = screen.getByRole("textbox", { name: "发送给 Pi 的消息" });
  act(() => input.focus());
  fireEvent.keyDown(input, { key: "F6" });
  const alpha = screen.getByRole("button", { name: "Alpha", expanded: true });
  expect(document.activeElement).toBe(alpha);
  fireEvent.keyDown(alpha, { key: "Escape" });
  expect(document.activeElement).toBe(input);
  expect(alpha.getAttribute("aria-expanded")).toBe("true");
});

it("已登记的原目录直接回到对应项目，不重复写入也不重启 Pi", async () => {
  fixtures.open.mockResolvedValueOnce("/a");
  render(<App />);
  await projectButton("Alpha");
  fireEvent.click(screen.getByRole("button", { name: "添加项目" }));
  await main().findByRole("heading", { name: "Alpha" });
  expect(fixtures.add).not.toHaveBeenCalled();
  expect(fixtures.chatStart).not.toHaveBeenCalled();
});

it("RPC 回收失败时保留工作区和历史，不创建新进程", async () => {
  fixtures.chatStop.mockRejectedValueOnce(new Error("RPC 回收未确认"));
  render(<App />);
  await openProject("Alpha");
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
    screen.getByRole("region", { name: "Alpha 的历史对话" }),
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
  await projectButton("Alpha");
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  const dialog = screen.getByRole("dialog", { name: "切换项目" });
  expect(document.querySelector(".app-main")?.contains(dialog)).toBe(false);
  expect(document.querySelector(".session-sidebar")?.contains(dialog)).toBe(
    false,
  );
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
  await projectButton("Alpha");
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
  await projectButton("Alpha");
  expect(fireEvent.keyDown(window, { key: "e", ...modifier })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  expect(screen.getByRole("dialog", { name: "切换项目" })).toBeDefined();
  fireEvent.keyDown(window, { key: "e", metaKey: true });
  expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
});

it("首次打开不启动 RPC，并提供新建会话入口", async () => {
  render(<App />);
  await openProject("Alpha");
  expect(
    screen.getByRole("region", { name: "Alpha 的历史对话" }),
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
  await openProject("Alpha");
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
