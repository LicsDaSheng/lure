import { expect, it } from "vitest";
import { projectTurns, toolPresentation } from "./chat-timeline";
import type { ChatItem } from "./chat";
it("按用户问题划分轮次，思考和工具逐项按顺序展示，正文不被吞入执行记录", () => {
  const items: ChatItem[] = [
    { id: "u", role: "user", text: "检查项目" },
    { id: "a", role: "assistant", thinking: "先读取配置", text: "" },
    {
      id: "tool:t",
      role: "tool",
      text: "内容",
      toolName: "read",
      args: '{"path":"Cargo.toml"}',
      toolStatus: "success",
    },
    { id: "answer", role: "assistant", text: "检查完成" },
    { id: "u2", role: "user", text: "下一步" },
  ];
  const turns = projectTurns(items);
  expect(turns.map((t) => t.id)).toEqual(["u", "u2"]);
  expect(turns[0].entries.map((e) => e.kind)).toEqual([
    "work",
    "work",
    "message",
  ]);
  expect(
    turns[0].entries
      .slice(0, 2)
      .map((e) => e.kind === "work" && e.activity.kind),
  ).toEqual(["thinking", "tool"]);
  expect(turns[1].entries).toEqual([]);
});
it("结构化内容块保持正文、思考、工具、正文的原始顺序，同一工具仅出现一次", () => {
  const turns = projectTurns([
    {
      id: "a",
      role: "assistant",
      text: "开头\n结论",
      blocks: {
        0: { type: "text", text: "开头" },
        1: { type: "thinking", text: "分析" },
        2: { type: "toolCall", text: "", toolCallId: "t" },
        3: { type: "text", text: "结论" },
      },
    },
    {
      id: "tool:t",
      role: "tool",
      text: "完成",
      toolName: "read",
      toolStatus: "success",
    },
  ]);
  expect(turns[0].entries.map((e) => e.kind)).toEqual([
    "message",
    "work",
    "work",
    "message",
  ]);
  expect(turns[0].entries[0]).toMatchObject({ text: "开头" });
  expect(turns[0].entries[3]).toMatchObject({ text: "结论" });
  expect(turns[0].entries.filter((e) => e.kind === "work")).toHaveLength(2);
});
it("增量更新不改变轮次和活动标识；不遗漏无用户消息的恢复历史", () => {
  const base: ChatItem[] = [
    {
      id: "tool:t",
      role: "tool",
      text: "a",
      toolName: "bash",
      toolStatus: "running",
    },
  ];
  const before = projectTurns(base);
  const after = projectTurns([
    { ...base[0], text: "ab", toolStatus: "success" },
  ]);
  expect(before[0].id).toBe(after[0].id);
  expect(before[0].entries[0].id).toBe(after[0].entries[0].id);
});
it("工具摘要仅取结构化参数，未知工具及非法参数有通用回退", () => {
  expect(
    toolPresentation({ toolName: "bash", args: '{"command":"pnpm test"}' }),
  ).toMatchObject({ label: "运行命令", target: "pnpm test", icon: "terminal" });
  expect(
    toolPresentation({ toolName: "read", args: '{"path":"src/main.ts"}' }),
  ).toMatchObject({ label: "读取文件", target: "src/main.ts" });
  expect(
    toolPresentation({ toolName: "edit", args: '{"path":"a.ts"}' }).label,
  ).toBe("编辑文件");
  expect(
    toolPresentation({ toolName: "write", args: '{"path":"a.ts"}' }).label,
  ).toBe("写入文件");
  expect(
    toolPresentation({ toolName: "grep", args: '{"pattern":"TODO"}' }).target,
  ).toBe("TODO");
  expect(
    toolPresentation({ toolName: "custom", args: "not json" }),
  ).toMatchObject({ label: "custom", target: "" });
  expect(toolPresentation({}).label).toBe("工具");
});
