import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { TerminalPane } from "./terminal";
import { Sessions, type Bridge, type RunEvent } from "../lib/sessions";
const fake = vi.hoisted(() => ({
  terminals: [] as any[],
  paste: vi.fn(),
  openLink: vi.fn(async () => {}),
  saveImage: vi.fn(async () => "/tmp/image.png"),
}));
vi.mock("../lib/bridge", () => ({
  openLink: fake.openLink,
  saveClipboardImage: fake.saveImage,
}));
vi.mock("../lib/terminal-links", () => ({
  pathLinkProvider: vi.fn(() => ({})),
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: any;
    cols = 80;
    rows = 24;
    data!: (text: string) => void;
    binary!: (text: string) => void;
    scroll!: () => void;
    resize!: () => void;
    osc: Record<number, (text: string) => unknown> = {};
    reset!: () => void;
    key!: (event: KeyboardEvent) => boolean;
    parser = {
      registerOscHandler: (id: number, fn: (text: string) => unknown) => {
        this.osc[id] = fn;
        return { dispose: vi.fn() };
      },
      registerEscHandler: (_id: unknown, fn: () => void) => {
        this.reset = fn;
        return { dispose: vi.fn() };
      },
    };
    buffer = { active: { type: "normal", viewportY: 0, baseY: 0 } };
    write = vi.fn();
    dispose = vi.fn();
    focus = vi.fn();
    scrollToBottom = vi.fn();
    paste = fake.paste;
    constructor(options: unknown) {
      this.options = options;
      fake.terminals.push(this);
    }
    open(element: HTMLElement) {
      element.innerHTML = '<div class="xterm-screen"></div>';
    }
    loadAddon() {}
    registerLinkProvider() {
      return { dispose: vi.fn() };
    }
    onData(fn: (text: string) => void) {
      this.data = fn;
      return { dispose: vi.fn() };
    }
    onBinary(fn: (text: string) => void) {
      this.binary = fn;
      return { dispose: vi.fn() };
    }
    onScroll(fn: () => void) {
      this.scroll = fn;
      return { dispose: vi.fn() };
    }
    onResize(fn: () => void) {
      this.resize = fn;
      return { dispose: vi.fn() };
    }
    attachCustomKeyEventHandler(fn: (event: KeyboardEvent) => boolean) {
      this.key = fn;
    }
  },
}));
const stylesheet = document.createElement("style");
stylesheet.textContent = readFileSync("frontend/theme.css", "utf8");

beforeEach(() => {
  document.head.append(stylesheet);
  document.documentElement.dataset.theme = "light";
  fake.terminals.length = 0;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  stylesheet.remove();
  document.documentElement.removeAttribute("data-theme");
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
function setup() {
  let receive!: (event: RunEvent) => void;
  const bridge: Bridge = {
    start: vi.fn(async (_id, _path, _size, handler) => {
      receive = handler;
      handler({ kind: "started" });
    }),
    stop: vi.fn(async () => {}),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
  };
  const sessions = new Sessions(bridge, vi.fn());
  const props = {
    path: "/a",
    active: true,
    theme: "light" as const,
    sessions,
    onClose: vi.fn(),
    onWorking: vi.fn(),
    onError: vi.fn(),
  };
  const view = render(<TerminalPane {...props} />);
  return {
    ...view,
    props,
    bridge,
    term: fake.terminals[0],
    receive: (event: RunEvent) => receive(event),
  };
}
it("原始输出、二进制输入和协议回复通过同一会话转发", async () => {
  const s = setup();
  s.receive({ kind: "output", bytes: [228, 184] });
  expect(s.term.write).toHaveBeenCalledWith(new Uint8Array([228, 184]));
  s.term.data("中文");
  s.term.binary("\xff");
  s.term.osc[7501]("?");
  await waitFor(() => expect(s.bridge.write).toHaveBeenCalledTimes(3));
  expect(s.bridge.write).toHaveBeenNthCalledWith(2, expect.any(String), [255]);
  s.term.osc[7501]("state=working");
  expect(s.props.onWorking).toHaveBeenLastCalledWith("/a", true);
  s.term.osc[133]("A");
  expect(s.props.onWorking).toHaveBeenLastCalledWith("/a", false);
  s.term.reset();
});
it("主题和可见性改变不销毁实例，卸载才释放", () => {
  const s = setup();
  expect(s.term.options.theme.background).toBe("#ffffff");
  expect(screen.getByRole("region", { name: "Pi 终端" }).className).toContain(
    "p-2",
  );
  document.documentElement.dataset.theme = "dark";
  s.rerender(<TerminalPane {...s.props} theme="dark" active={false} />);
  expect(fake.terminals).toHaveLength(1);
  expect(s.term.options.theme.background).toBe("#1c1e2c");
  expect(s.term.options.theme.green).toBe("#50fa7b");
  document.documentElement.dataset.theme = "light";
  expect(s.term.dispose).not.toHaveBeenCalled();
  s.rerender(<TerminalPane {...s.props} />);
  expect(s.term.focus).toHaveBeenCalled();
  expect(s.term.options.theme.background).toBe("#ffffff");
  expect(s.bridge.start).toHaveBeenCalledTimes(1);
  expect(s.bridge.stop).not.toHaveBeenCalled();
  s.unmount();
  expect(s.term.dispose).toHaveBeenCalledOnce();
});
it("主题切换持续启用对比度保护且不改写程序指定的颜色", () => {
  const s = setup();
  // 模拟浅色消息背景与默认前景混用，以及程序显式输出的低对比度颜色。
  const bytes = new TextEncoder().encode(
    "\x1b[48;2;227;231;240m用户消息 hello\x1b[0m\r\n" +
      "\x1b[38;2;245;245;245;48;2;227;231;240m显式颜色\x1b[0m",
  );
  s.receive({ kind: "output", bytes: Array.from(bytes) });
  expect(Array.from(s.term.write.mock.calls.at(-1)![0])).toEqual(
    Array.from(bytes),
  );
  expect(s.term.options.minimumContrastRatio).toBe(4.5);
  for (const theme of ["dark", "light", "dark"] as const) {
    document.documentElement.dataset.theme = theme;
    s.rerender(<TerminalPane {...s.props} theme={theme} />);
    expect(s.term.options.minimumContrastRatio).toBe(4.5);
    expect(s.term.options.theme.foreground).toBe(
      theme === "dark" ? "#f8f8f2" : "#20212c",
    );
  }
  expect(s.term.write).toHaveBeenCalledTimes(1);
  expect(fake.terminals).toHaveLength(1);
  expect(s.bridge.start).toHaveBeenCalledTimes(1);
  expect(s.bridge.stop).not.toHaveBeenCalled();
});
it("普通键与组合输入不截获，桌面命令和 Shift+Enter 正确编码", () => {
  const s = setup();
  expect(s.term.key(new KeyboardEvent("keydown", { key: "a" }))).toBe(true);
  expect(
    s.term.key(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true }),
    ),
  ).toBe(true);
  for (const key of ["n", "r"])
    expect(
      s.term.key(new KeyboardEvent("keydown", { key, ctrlKey: true })),
    ).toBe(false);
  expect(
    s.term.key(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true })),
  ).toBe(false);
  expect(s.bridge.write).toHaveBeenCalledTimes(3);
});
it("文本粘贴移除 ESC，不直接提交", () => {
  const s = setup();
  const host = s.container.querySelector(".xterm-screen")!.parentElement!;
  fireEvent.paste(host, {
    clipboardData: { items: [], getData: () => "hello\x1b[201~" },
  });
  expect(fake.paste).toHaveBeenCalledWith("hello[201~");
});
it("退出后显示退出码，可请求重启或关闭", async () => {
  const s = setup();
  s.receive({ kind: "exited", code: 7 });
  s.rerender(<TerminalPane {...s.props} />);
  expect(screen.getByRole("status").textContent).toContain("7");
  fireEvent.click(screen.getByRole("button", { name: "重新启动" }));
  await waitFor(() => expect(s.bridge.start).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "停止 Pi 并返回首页" }));
  expect(s.props.onClose).toHaveBeenCalledOnce();
});
it("图片粘贴保存原始数据，落盘失败不写无效路径", async () => {
  const s = setup();
  const host = s.container.querySelector(".xterm-screen")!.parentElement!;
  const image = {
    size: 1,
    type: "image/png",
    arrayBuffer: async () => new Uint8Array([1]).buffer,
  };
  const paste = () =>
    fireEvent.paste(host, {
      clipboardData: {
        items: [{ type: "image/png", getAsFile: () => image }],
        getData: () => "",
      },
    });
  paste();
  await waitFor(() =>
    expect(fake.paste).toHaveBeenCalledWith("/tmp/image.png"),
  );
  fake.paste.mockClear();
  fake.saveImage.mockRejectedValueOnce(new Error("无法保存"));
  paste();
  await waitFor(() =>
    expect(s.props.onError).toHaveBeenCalledWith("Error: 无法保存"),
  );
  expect(fake.paste).not.toHaveBeenCalled();
});
it("重启后的新代次不接收旧图片粘贴", async () => {
  const s = setup();
  let resolve!: (path: string) => void;
  fake.saveImage.mockImplementationOnce(
    () =>
      new Promise<string>((r) => {
        resolve = r;
      }),
  );
  const host = s.container.querySelector(".xterm-screen")!.parentElement!;
  fireEvent.paste(host, {
    clipboardData: {
      items: [
        {
          type: "image/png",
          getAsFile: () => ({
            size: 1,
            type: "image/png",
            arrayBuffer: async () => new ArrayBuffer(1),
          }),
        },
      ],
      getData: () => "",
    },
  });
  await waitFor(() => expect(fake.saveImage).toHaveBeenCalled());
  await s.props.sessions.restart(
    "/a",
    { columns: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 },
    vi.fn(),
  );
  resolve("/tmp/late.png");
  await Promise.resolve();
  expect(fake.paste).not.toHaveBeenCalled();
});
