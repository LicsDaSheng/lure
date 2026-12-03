import { cleanup, renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTheme } from "./use-theme";

const native = vi.hoisted(() => ({
  setTheme: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => native }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("macOS 原生标题栏跟随应用主题，切换时同步", async () => {
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  const { result } = renderHook(useTheme);
  await waitFor(() =>
    expect(native.setTheme).toHaveBeenLastCalledWith("light"),
  );
  act(() => result.current.chooseTheme("dark"));
  await waitFor(() => expect(native.setTheme).toHaveBeenLastCalledWith("dark"));
});
it("其他平台不改变原生窗口外观", () => {
  vi.stubGlobal("navigator", { platform: "Win32" });
  renderHook(useTheme);
  expect(native.setTheme).not.toHaveBeenCalled();
});
it("原生主题同步失败不阻断应用主题", async () => {
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  native.setTheme.mockRejectedValueOnce(new Error("外观同步失败"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { result } = renderHook(useTheme);
  expect(result.current.theme).toBe("light");
  await waitFor(() => expect(warn).toHaveBeenCalled());
});
