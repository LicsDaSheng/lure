import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("frontend/styles.css", "utf8");

function block(selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]+)\\}`))?.[1] ?? "";
}

function luminance(hex: string) {
  const rgb = hex.match(/\w\w/g)!.map((value) => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

describe("导航区域配色", () => {
  it.each([":root", ".dark"])("%s 导航与画布保持明确的明度差", (theme) => {
    const values = block(theme);
    const sidebar = values.match(/--sidebar: #(\w{6});/)![1];
    const background = values.match(/--background: #(\w{6});/)![1];
    const levels = [luminance(sidebar), luminance(background)].sort(
      (a, b) => a - b,
    );
    // 区域层次的设计下限，不是文字无障碍对比标准。
    expect((levels[1] + 0.05) / (levels[0] + 0.05)).toBeGreaterThanOrEqual(
      1.15,
    );
  });

  it("顶部和左侧导航使用连续底色，分隔线属于内容面板", () => {
    expect(block(".app-rail")).toContain("background: var(--sidebar);");
    expect(block(".app-toolbar")).toContain("background: var(--sidebar);");
    expect(block(".app-shell")).toContain("background: var(--sidebar);");
    expect(block(".app-rail")).not.toContain("border-right:");
    expect(block(".app-body")).toContain(
      "border-top: 1px solid var(--sidebar-border);",
    );
    expect(block(".app-body")).toContain(
      "border-left: 1px solid var(--sidebar-border);",
    );
    for (const theme of [":root", ".dark"]) {
      expect(block(theme)).toMatch(/--sidebar-border: #\w{6};/);
    }
  });
});

describe("应用窗口圆角", () => {
  it("原生窗口透明，避免圆角外露出矩形底色", () => {
    const config = JSON.parse(
      readFileSync("crates/lure-desktop/tauri.conf.json", "utf8"),
    );
    const window = config.app.windows.find(
      (item: { label: string }) => item.label === "main",
    );
    expect(window.decorations).toBe(false);
    expect(window.transparent).toBe(true);
    expect(block("html")).toContain("background: transparent;");
    expect(block("body")).toContain("background: transparent;");
  });

  it("整窗统一裁切四角，包含固定浮层和弹框遮罩", () => {
    expect(block(":root")).toContain("--window-radius: 12px;");
    expect(block("body")).toContain(
      "clip-path: inset(0 round var(--window-radius));",
    );
    expect(block(".app-shell")).toContain(
      "border-radius: var(--window-radius);",
    );
    expect(block(".app-shell")).toContain("overflow: hidden;");
  });
});

it("主内容区以左上圆角嵌入导航框架，深浅主题不覆盖框架颜色", () => {
  expect(block(".app-body")).toContain("border-radius: 24px 0 0 0;");
  expect(block(".app-body")).toContain("overflow: hidden;");
  expect(block(".app-body")).toContain("var(--background)");
  expect(block(".dark .app-body")).toContain("var(--background)");
  expect(block(".dark .app-shell")).toBe("");
  expect(block(".app-body.has-workspace")).toContain(
    "padding: 12px 14px 16px 12px;",
  );
});

it("导航和顶部紧凑布局，悬浮项目列表仍紧贴导航入口", () => {
  expect(block(".app-shell")).toContain(
    "grid-template-columns: 52px minmax(0, 1fr);",
  );
  expect(block(".app-shell")).toContain(
    "grid-template-rows: 48px minmax(0, 1fr);",
  );
  expect(block(".app-rail .rail-button")).toContain("width: 40px;");
  expect(block(".app-rail .rail-button")).toContain("height: 40px;");
  expect(block(".app-toolbar .app-brand")).toContain("height: 36px;");
  expect(block(".project-sidebar")).toContain("left: 52px;");
  expect(block(".project-sidebar")).toContain("top: 96px;");
  expect(css).not.toContain("grid-template-rows: 60px minmax(0, 1fr);");
});

it("终端不显示外框描边，保留留白、圆角和主题底色", () => {
  expect(block(".app-body.has-terminal")).toBe("");
  expect(block(".app-body.has-workspace")).toContain(
    "padding: 12px 14px 16px 12px;",
  );
  expect(block(".has-workspace .app-main")).toContain(
    "border: 1px solid var(--border);",
  );
  expect(block(".has-workspace .app-main")).toContain("border-radius: 16px;");
  const terminal = block(".has-terminal .app-main");
  expect(terminal).toContain("background: var(--terminal-background);");
  expect(terminal).toContain("border: 0;");
  expect(terminal).not.toContain("border-radius:");
  expect(block(":root")).toContain("--terminal-background: #fcfcfc;");
  expect(block(".dark")).toContain("--terminal-background: #211d35;");
});
