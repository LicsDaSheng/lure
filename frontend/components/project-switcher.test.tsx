import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { ProjectSwitcher } from "./project-switcher";

afterEach(cleanup);

function setup(
  projects = [
    { name: "Alpha", path: "/a" },
    { name: "Beta", path: "/b" },
  ],
  loading = false,
  runningPaths: string[] = [],
) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const onRestoreFocus = vi.fn();
  const view = render(
    <ProjectSwitcher
      projects={projects}
      loading={loading}
      active={null}
      status={() => null}
      isRunning={(path) => runningPaths.includes(path)}
      onSelect={onSelect}
      onClose={onClose}
      onRestoreFocus={onRestoreFocus}
    />,
  );
  return { ...view, onSelect, onClose, onRestoreFocus };
}

it.each([false, true])(
  "空列表可关闭且方向键不会选择项目，加载状态 %s",
  (loading) => {
    const { onSelect, onClose } = setup([], loading);
    expect(
      screen.getByText(loading ? "正在读取项目…" : "尚未添加项目"),
    ).toBeDefined();
    for (const key of ["ArrowDown", "ArrowUp", "Enter", "1"])
      fireEvent.keyDown(document.activeElement!, { key });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭弹框" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  },
);

it("鼠标点击直接选择，Tab 焦点变化同步选中，Enter 不误拦截关闭按钮", () => {
  const { onSelect, onClose } = setup();
  const beta = screen.getByRole("button", { name: /Beta/ });
  fireEvent.focus(beta);
  expect(beta.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(beta);
  expect(onSelect).toHaveBeenCalledWith({ name: "Beta", path: "/b" });
  const close = screen.getByRole("button", { name: "关闭弹框" });
  close.focus();
  expect(fireEvent.keyDown(close, { key: "Enter" })).toBe(true);
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it("输入法组合中的 Enter、方向键、数字及 Escape 不触发选择", () => {
  const { onSelect, onClose } = setup();
  for (const key of ["Enter", "ArrowDown", "1"]) {
    expect(
      fireEvent.keyDown(document.activeElement!, { key, isComposing: true }),
    ).toBe(true);
  }
  fireEvent.keyDown(document.activeElement!, {
    key: "Escape",
    isComposing: true,
  });
  expect(onSelect).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("运行中置顶并独立编号，非运行中无数字，两组之间显示分隔线", () => {
  const projects = [
    { name: "Alpha", path: "/a" },
    { name: "Beta", path: "/b" },
    { name: "Gamma", path: "/c" },
    { name: "Delta", path: "/d" },
  ];
  const { onSelect } = setup(projects, false, ["/b", "/d"]);
  const running = screen.getByRole("group", { name: "运行中" });
  const stopped = screen.getByRole("group", { name: "非运行中" });
  expect(
    within(running)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Beta/b1", "Delta/d2"]);
  expect(
    within(stopped)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Alpha/a", "Gamma/c"]);
  expect(screen.getByRole("separator")).toBeDefined();
  expect(document.activeElement?.textContent).toBe("Beta/b1");
  fireEvent.keyDown(document.activeElement!, { key: "2" });
  expect(onSelect).toHaveBeenLastCalledWith(projects[3]);
  expect(fireEvent.keyDown(document.activeElement!, { key: "3" })).toBe(true);
  expect(onSelect).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toBe("Alpha/a");
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  expect(onSelect).toHaveBeenLastCalledWith(projects[0]);
});

it.each([{ paths: [] }, { paths: ["/a", "/b"] }])(
  "只有单组时不显示分隔线，运行路径 $paths",
  ({ paths }) => {
    const { onSelect } = setup(undefined, false, paths);
    expect(screen.queryByRole("separator")).toBeNull();
    if (!paths.length) {
      expect(document.querySelectorAll("kbd")).toHaveLength(0);
      expect(fireEvent.keyDown(document.activeElement!, { key: "1" })).toBe(
        true,
      );
      expect(onSelect).not.toHaveBeenCalled();
    } else {
      expect(document.querySelectorAll("kbd")).toHaveLength(2);
      fireEvent.keyDown(document.activeElement!, { key: "1" });
      expect(onSelect).toHaveBeenCalledWith({ name: "Alpha", path: "/a" });
    }
  },
);

it.each([
  { down: { key: "ArrowDown" }, up: { key: "ArrowUp" } },
  { down: { key: "j", ctrlKey: true }, up: { key: "k", ctrlKey: true } },
])(
  "方向键与 Ctrl+J/K 均可跨分组循环选择，Enter 打开且不透传",
  ({ down, up }) => {
    const { onSelect } = setup(undefined, false, ["/b"]);
    const running = screen.getByRole("button", { name: /Beta/ });
    const stopped = screen.getByRole("button", { name: /Alpha/ });
    const forwarded = vi.fn();
    running.addEventListener("keydown", forwarded);
    expect(document.activeElement).toBe(running);
    expect(fireEvent.keyDown(running, down)).toBe(false);
    expect(document.activeElement).toBe(stopped);
    expect(forwarded).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(stopped, up)).toBe(false);
    expect(document.activeElement).toBe(running);
    fireEvent.keyDown(running, up);
    expect(document.activeElement).toBe(stopped);
    fireEvent.keyDown(stopped, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith({ name: "Alpha", path: "/a" });
  },
);

it("Ctrl+J/K 不处理组合输入、额外修饰键与普通 j/k", () => {
  const { onSelect } = setup();
  const first = document.activeElement!;
  for (const event of [
    { key: "j" },
    { key: "k" },
    { key: "j", ctrlKey: true, isComposing: true },
    { key: "j", ctrlKey: true, shiftKey: true },
    { key: "j", ctrlKey: true, metaKey: true },
    { key: "k", ctrlKey: true, altKey: true },
    { key: "Enter", ctrlKey: true },
  ]) {
    expect(fireEvent.keyDown(first, event)).toBe(true);
    expect(document.activeElement).toBe(first);
  }
  expect(onSelect).not.toHaveBeenCalled();
});
