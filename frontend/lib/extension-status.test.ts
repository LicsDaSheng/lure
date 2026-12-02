import { expect, it } from "vitest";
import { plainExtensionStatus } from "./extension-status";
it("移除标准 SGR、OSC 链接及遗留颜色码，保留中文、换行和普通方括号", () => {
  expect(
    plainExtensionStatus(
      "\x1b[1;38;2;12;34;56m额度\x1b[0m\n\x1b]8;;https://example.com\x07说明\x1b]8;;\x07",
    ),
  ).toBe("额度\n说明");
  expect(
    plainExtensionStatus("[38:2::12:34:56m75%[0m [可用] [1,2] [m] --"),
  ).toBe("75% [可用] [1,2] [m] --");
  expect(plainExtensionStatus("")).toBe("");
});
