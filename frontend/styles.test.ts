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

  it("导航使用主题底色和独立的右侧分隔线", () => {
    expect(block(".app-rail")).toContain("background: var(--sidebar);");
    expect(block(".app-rail")).toContain(
      "border-right: 1px solid var(--sidebar-border);",
    );
    for (const theme of [":root", ".dark"]) {
      expect(block(theme)).toMatch(/--sidebar-border: #\w{6};/);
    }
  });
});
