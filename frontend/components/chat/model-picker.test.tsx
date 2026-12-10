import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { ModelPicker } from "./model-picker";
const a = { provider: "one", id: "same", name: "模型 A" };
const b = { provider: "two", id: "same", name: "模型 B" };
const props = {
  models: [a, b],
  model: a,
  loading: false,
  switching: false,
  disabled: false,
  onSelect: vi.fn(),
  onRefresh: vi.fn(),
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const trigger = () => screen.getByRole("button", { name: "对话模型" });
it("点击胶囊入口展开列表，按供应商分组且仅标记当前模型，选择后收起但不提前更新", () => {
  const view = render(<ModelPicker {...props} />);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(trigger().textContent).toContain("模型 A");
  fireEvent.click(trigger());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("group", { name: "one" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "two" })).toBeTruthy();
  expect(
    screen
      .getByRole("option", { name: "模型 A" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("option", { name: "模型 B" }));
  expect(props.onSelect).toHaveBeenCalledWith(b);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(trigger().textContent).toContain("模型 A");
  view.rerender(<ModelPicker {...props} model={b} />);
  expect(trigger().textContent).toContain("模型 B");
});
it("空列表、未设置及当前模型不在列表时明确展示，刷新保留在弹层内", () => {
  const view = render(
    <ModelPicker {...props} models={[]} model={null} error="查询失败" />,
  );
  expect(screen.getByRole("alert").textContent).toContain("查询失败");
  fireEvent.click(trigger());
  expect(screen.getByText("暂无可用模型")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "刷新模型列表" }));
  expect(props.onRefresh).toHaveBeenCalledOnce();
  view.rerender(<ModelPicker {...props} model={null} />);
  expect(trigger().textContent).toContain("未设置模型");
  view.rerender(<ModelPicker {...props} models={[a]} model={b} />);
  expect(trigger().textContent).toContain("模型 B");
});
it("键盘展开、方向键选择、Enter 确认，Escape 关闭并恢复入口焦点", () => {
  render(<ModelPicker {...props} />);
  trigger().focus();
  fireEvent.keyDown(trigger(), { key: "ArrowUp" });
  const list = screen.getByRole("listbox");
  expect(document.activeElement).toBe(list);
  fireEvent.keyDown(list, { key: "ArrowDown" });
  fireEvent.keyDown(list, { key: "Enter" });
  expect(props.onSelect).toHaveBeenCalledWith(b);
  expect(document.activeElement).toBe(trigger());
  fireEvent.click(trigger());
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(trigger());
});
it("点击外部或焦点移出关闭，不触发模型切换", () => {
  render(
    <>
      <ModelPicker {...props} />
      <button>外部</button>
    </>,
  );
  fireEvent.click(trigger());
  fireEvent.pointerDown(screen.getByText("外部"));
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.click(trigger());
  act(() => screen.getByText("外部").focus());
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(props.onSelect).not.toHaveBeenCalled();
});
it("加载、切换、不可操作时关闭弹层、禁用入口并显示进度", () => {
  const view = render(<ModelPicker {...props} />);
  fireEvent.click(trigger());
  view.rerender(<ModelPicker {...props} loading />);
  expect((trigger() as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("加载");
  view.rerender(<ModelPicker {...props} switching />);
  expect(screen.getByRole("status").textContent).toContain("切换");
  view.rerender(<ModelPicker {...props} disabled />);
  expect((trigger() as HTMLButtonElement).disabled).toBe(true);
});
