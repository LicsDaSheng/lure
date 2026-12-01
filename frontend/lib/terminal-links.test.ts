import { expect, it, vi } from "vitest";
import type { IBufferLine, ILink, Terminal } from "@xterm/xterm";
import { logicalLine, pathLinkProvider } from "./terminal-links";
const mocks = vi.hoisted(() => ({
  detect: vi.fn(),
  open: vi.fn(async () => {}),
}));
vi.mock("./bridge", () => ({
  detectLinks: mocks.detect,
  openLink: mocks.open,
}));
function line(cells: [string, number][], isWrapped = false) {
  return {
    length: cells.length,
    isWrapped,
    getCell: (index: number) => ({
      getChars: () => cells[index][0],
      getWidth: () => cells[index][1],
    }),
  } as IBufferLine;
}
const lines = [
  line([
    ["中", 2],
    ["", 0],
    ["/", 1],
    ["t", 1],
  ]),
  line(
    [
      ["a", 1],
      [".", 1],
      ["r", 1],
      ["s", 1],
    ],
    true,
  ),
  line([["x", 1]]),
];
const buffer = { length: 3, getLine: (index: number) => lines[index] };
it("软换行链接保持单元坐标，跳过宽字符占位，不合并硬换行", () => {
  const chars = logicalLine(buffer, 2);
  expect(chars.map((char) => char.ch).join("")).toBe("中/ta.rs");
  expect(chars[0]).toEqual({ ch: "中", row: 1, column: 1, width: 2 });
  expect(chars.at(-1)).toEqual({ ch: "s", row: 2, column: 4, width: 1 });
});
it("链接坐标经 IPC 识别，只有修饰键点击调用系统打开", async () => {
  mocks.detect.mockResolvedValue([
    { target: "/ta.rs", kind: "path", range: { start: 1, end: 7 } },
  ]);
  const error = vi.fn();
  const provider = pathLinkProvider(
    { buffer: { active: buffer } } as Terminal,
    "/project",
    error,
  );
  const links = await new Promise<ILink[] | undefined>((resolve) =>
    provider.provideLinks(2, resolve),
  );
  expect(links?.[0].range).toEqual({
    start: { x: 3, y: 1 },
    end: { x: 4, y: 2 },
  });
  links![0].activate(new MouseEvent("click"), "/ta.rs");
  expect(mocks.open).not.toHaveBeenCalled();
  links![0].activate(new MouseEvent("click", { metaKey: true }), "/ta.rs");
  expect(mocks.open).toHaveBeenCalledWith("/ta.rs", "/project", "path");
  mocks.detect.mockRejectedValue(new Error("不可用"));
  expect(
    await new Promise((resolve) => provider.provideLinks(2, resolve)),
  ).toBeUndefined();
});
