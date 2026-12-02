import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("frontend/styles.css", "utf8");
const themeCss = readFileSync("frontend/theme.css", "utf8");

function block(selector: string, source = css) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    source.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]+)\\}`))?.[1] ?? ""
  );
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

describe("主题色板", () => {
  it.each([":root", ':root[data-theme="dark"]'])(
    "%s 常用文字和状态色满足 WCAG AA",
    (theme) => {
      const tokens = Object.fromEntries(
        Array.from(
          block(theme, themeCss).matchAll(/--([\w-]+): #(\w{6});/g),
          ([, name, color]) => [name, color],
        ),
      );
      const textPairs = {
        foreground: [
          "background",
          "content",
          "card",
          "popover",
          "selected",
          "code",
        ],
        "muted-foreground": [
          "background",
          "titlebar",
          "activity-bar",
          "sidebar",
          "selected",
          "input",
          "popover",
          "code",
          "hover",
          "accent",
        ],
        "subtle-foreground": ["sidebar", "selected", "hover", "content"],
        placeholder: ["input"],
        "primary-foreground": ["primary", "primary-hover"],
        primary: ["selected", "accent"],
        link: ["content", "hover"],
        "chat-user-text": ["chat-user-bg"],
        error: ["content", "popover", "hover"],
        success: ["content", "success-muted", "hover"],
        info: ["content", "hover"],
        warning: ["content", "hover", "popover"],
        thinking: ["content", "hover"],
        "tool-call": ["content", "hover"],
        cancelled: ["content", "hover"],
        "disabled-foreground": ["disabled"],
      };
      for (const [foreground, backgrounds] of [
        ...Object.entries(textPairs),
        ...Object.keys(tokens)
          .filter((name) => name.startsWith("syntax-"))
          .map((name) => [name, ["code"]] as const),
      ]) {
        for (const background of backgrounds) {
          expect(tokens[foreground], foreground).toBeDefined();
          expect(tokens[background], background).toBeDefined();
          const colors = [
            luminance(tokens[foreground]),
            luminance(tokens[background]),
          ].sort((a, b) => a - b);
          expect(
            (colors[1] + 0.05) / (colors[0] + 0.05),
            `${foreground} on ${background}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );

  it("顶栏和导航使用各自的纯色表面，主面板以细线分隔", () => {
    expect(block(".app-rail")).toContain("background: var(--activity-bar);");
    expect(block(".app-toolbar")).toContain("background: var(--titlebar);");
    expect(block(".app-shell")).toContain("background: var(--background);");
    expect(block(".app-rail")).not.toContain("border-right:");
    expect(block(".app-body")).toContain(
      "border-top: 1px solid var(--divider);",
    );
    expect(block(".app-body")).toContain(
      "border-left: 1px solid var(--divider);",
    );
    expect(css).not.toMatch(/gradient\(|backdrop-filter:|workspace-waves\.svg/);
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
  expect(terminal).toContain("background: var(--content);");
  expect(terminal).toContain("border: 0;");
  expect(terminal).not.toContain("border-radius:");
});
