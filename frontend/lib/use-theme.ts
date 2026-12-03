import { useEffect, useLayoutEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isMacOS } from "./platform";

export type Theme = "light" | "dark";

const storageKey = "lure.theme";

function readTheme(): Theme {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === "light" || value === "dark") return value;
  } catch {
    // 外观切换也适用于本地存储不可用的 WebView。
  }
  return "light";
}

export function useTheme() {
  const [theme, setTheme] = useState(readTheme);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme !== theme) {
      root.setAttribute("data-theme-changing", "");
      root.dataset.theme = theme;
      // 提交整套色板后恢复组件过渡，避免文字与旧背景短暂混用。
      root.getBoundingClientRect();
      root.removeAttribute("data-theme-changing");
    }
  }, [theme]);

  useEffect(() => {
    if (!isMacOS() || !isTauri()) return;
    void getCurrentWindow()
      .setTheme(theme)
      .catch((reason) => {
        console.warn("原生窗口主题同步失败", reason);
      });
  }, [theme]);

  function chooseTheme(value: Theme) {
    setTheme(value);
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      // 当前窗口中的选择仍会生效。
    }
  }

  return { theme, chooseTheme };
}
