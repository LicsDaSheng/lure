import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WindowControls } from "./window-controls";
const actions = vi.hoisted(() => ({
  close: vi.fn(),
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => actions }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it("窗口按钮调用 Tauri 原生生命周期操作", async () => {
  render(<WindowControls onError={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "关闭窗口" }));
  fireEvent.click(screen.getByRole("button", { name: "最小化窗口" }));
  fireEvent.click(screen.getByRole("button", { name: "最大化或还原窗口" }));
  await waitFor(() =>
    Object.values(actions).forEach((action) =>
      expect(action).toHaveBeenCalledOnce(),
    ),
  );
});
it("窗口操作错误显示而不吞掉", async () => {
  actions.close.mockRejectedValueOnce(new Error("关闭失败"));
  const onError = vi.fn();
  render(<WindowControls onError={onError} />);
  fireEvent.click(screen.getByRole("button", { name: "关闭窗口" }));
  await waitFor(() => expect(onError).toHaveBeenCalledWith("Error: 关闭失败"));
});

it("macOS 为原生红绿灯预留空间，不渲染自绘按钮", () => {
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  const { container } = render(<WindowControls onError={vi.fn()} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(container.querySelector(".native-window-controls")).not.toBeNull();
  expect(
    Object.values(actions).every((action) => action.mock.calls.length === 0),
  ).toBe(true);
});
