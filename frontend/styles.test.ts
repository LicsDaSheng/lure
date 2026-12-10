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

it("RPC 工作区保留历史侧栏和对话面板，不包含终端样式", () => {
  expect(block(".app-body.has-chat")).toContain(
    "grid-template-columns: 270px minmax(0, 1fr);",
  );
  expect(block(".has-workspace .app-main")).toContain(
    "border: 1px solid var(--border);",
  );
  expect(block(".has-workspace .app-main")).toContain("border-radius: 16px;");
  expect(css).not.toMatch(/xterm|has-terminal|workspace-modes/);
});

it("项目切换弹框沿用纯色浮层、22px 圆角与细线边框，并约束窗口内滚动", () => {
  const dialog = block(".project-switcher");
  expect(dialog).toContain("width: min(520px, calc(100vw - 32px));");
  expect(dialog).toContain("max-height: calc(100dvh - 48px);");
  expect(dialog).toContain("border-radius: 22px;");
  expect(dialog).toContain("border: 1px solid var(--border);");
  expect(dialog).toContain("background: var(--popover);");
  expect(dialog).toContain("padding: 0;");
  expect(block(".project-switcher-list")).toContain("overflow-y: auto;");
  expect(block(".project-switcher-list")).toContain("min-height: 0;");
});

it("项目切换条目用紫色表达选中，键盘焦点和数字提示使用统一令牌", () => {
  expect(block(".project-switcher-item")).toContain("border-radius: 14px;");
  expect(block('.project-switcher-item[aria-pressed="true"]')).toContain(
    "background: var(--selected);",
  );
  expect(
    block('.project-switcher-item[aria-pressed="true"]::before'),
  ).toContain("background: var(--primary);");
  expect(block(".project-switcher-item:focus-visible")).toContain(
    "outline: 2px solid var(--ring);",
  );
  expect(block(".project-switcher-shortcut")).toContain(
    "background: var(--input);",
  );
  expect(block(".project-switcher-separator")).toContain(
    "border-top: 1px solid var(--border);",
  );
  expect(block('.project-switcher > [aria-label="关闭弹框"]')).toContain(
    "width: 40px;",
  );
});

describe("macOS 原生窗口", () => {
  it("Overlay 配置保留尺寸约束并启用原生红绿灯", () => {
    const base = JSON.parse(
      readFileSync("crates/lure-desktop/tauri.conf.json", "utf8"),
    ).app.windows[0];
    const mac = JSON.parse(
      readFileSync("crates/lure-desktop/tauri.macos.conf.json", "utf8"),
    ).app.windows[0];
    expect(mac).toMatchObject({
      label: base.label,
      width: base.width,
      height: base.height,
      minWidth: base.minWidth,
      minHeight: base.minHeight,
      decorations: true,
      transparent: false,
      titleBarStyle: "Overlay",
      hiddenTitle: true,
      trafficLightPosition: { x: 14, y: 17 },
    });
  });
  it("系统负责外轮廓及全屏裁切，顶栏为原生按钮保留空间", () => {
    expect(block(':root[data-platform="macos"]')).toContain(
      "--window-radius: 0px;",
    );
    expect(block(':root[data-platform="macos"] body')).toContain(
      "clip-path: none;",
    );
    expect(block(".native-window-controls")).toContain("flex: 0 0 64px;");
  });
});

it("工具标题只占一行，文本限宽省略并为状态留出空间", () => {
  expect(block(".work-entry-heading")).toContain("white-space: nowrap;");
  const text = block(".work-entry-title");
  for (const rule of [
    "min-width: 0;",
    "max-width: 64ch;",
    "overflow: hidden;",
    "text-overflow: ellipsis;",
  ])
    expect(text).toContain(rule);
});

it("展开的工具详情固定高度，长内容在面板内纵向滚动", () => {
  const detail = block(".work-entry-detail");
  expect(detail).toContain("height: 240px;");
  expect(detail).toContain("overflow-y: auto;");
});
