import type { ChatItem } from "./chat";
export type Activity =
  | { id: string; kind: "thinking"; text: string }
  | { id: string; kind: "tool"; item: ChatItem };
export type TimelineEntry =
  | {
      id: string;
      kind: "message";
      text: string;
      completion?: ChatItem["completion"];
      streaming?: boolean;
    }
  | { id: string; kind: "work"; activities: Activity[] };
export interface ChatTurn {
  id: string;
  copyReady: boolean;
  finalAnswerId?: string;
  user?: ChatItem;
  entries: TimelineEntry[];
}
export function projectTurns(items: readonly ChatItem[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  const finalAnswers = new Map<ChatTurn, ChatItem>();
  const finalTextIds = new Map<ChatItem, string>();
  const tools = new Map(
    items.filter((i) => i.role === "tool").map((i) => [i.id, i]),
  );
  const referenced = new Set(
    items.flatMap((i) =>
      Object.values(i.blocks ?? {}).flatMap((b) =>
        b.toolCallId ? ["tool:" + b.toolCallId] : [],
      ),
    ),
  );
  const seen = new Set<string>();
  let turn: ChatTurn | undefined;
  const current = () => {
    if (!turn) {
      turn = { id: "history:" + items[0]?.id, entries: [], copyReady: true };
      turns.push(turn);
    }
    return turn;
  };
  const activity = (value: Activity) => {
    const entries = current().entries;
    const last = entries.at(-1);
    if (last?.kind === "work") last.activities.push(value);
    else
      entries.push({
        id: "work:" + value.id,
        kind: "work",
        activities: [value],
      });
  };
  const tool = (item: ChatItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    activity({ id: item.id, kind: "tool", item });
  };
  for (const item of items) {
    if (item.role === "user") {
      turn = {
        id: item.id,
        user: item,
        entries: [],
        copyReady: item.copyReady !== false,
      };
      turns.push(turn);
      continue;
    }
    if (item.copyReady === false || item.streaming) current().copyReady = false;
    if (item.role === "assistant") finalAnswers.set(current(), item);
    if (item.role === "tool") {
      if (!referenced.has(item.id)) tool(item);
      continue;
    }
    const blocks =
      item.blocks && Object.keys(item.blocks).length
        ? Object.entries(item.blocks).sort(([a], [b]) => Number(a) - Number(b))
        : ([
            ["thinking", { type: "thinking", text: item.thinking ?? "" }],
            ["text", { type: "text", text: item.text }],
          ] as const);
    const texts = blocks.filter(([, b]) => b.type === "text" && b.text.trim());
    for (const [index, block] of blocks) {
      const id = item.id + ":" + index;
      if (block.type === "toolCall" && "toolCallId" in block) {
        const found = tools.get("tool:" + block.toolCallId);
        if (found) tool(found);
      } else if (block.text.trim()) {
        if (block.type === "thinking")
          activity({ id, kind: "thinking", text: block.text });
        else if (block.type === "text") {
          finalTextIds.set(item, id);
          current().entries.push({
            id,
            kind: "message",
            text: block.text,
            streaming: item.streaming,
            completion:
              index === texts.at(-1)?.[0] ? item.completion : undefined,
          });
        }
      }
    }
  }
  return turns.map((turn) => {
    const answer = finalAnswers.get(turn);
    return {
      ...turn,
      finalAnswerId: answer ? finalTextIds.get(answer) : undefined,
      copyReady:
        turn.copyReady &&
        answer?.copyReady === true &&
        answer.completion === "complete",
    };
  });
}
export function toolPresentation(item: Pick<ChatItem, "toolName" | "args">) {
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(item.args ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      args = parsed;
  } catch {
    /* 未知工具参数仍可在详情中原样查看。 */
  }
  const string = (...keys: string[]) =>
    keys.map((k) => args[k]).find((v): v is string => typeof v === "string") ??
    "";
  switch (item.toolName?.toLowerCase()) {
    case "bash":
      return { icon: "terminal", label: "运行命令", target: string("command") };
    case "read":
      return {
        icon: "file",
        label: "读取文件",
        target: string("path", "file_path"),
      };
    case "edit":
      return {
        icon: "edit",
        label: "编辑文件",
        target: string("path", "file_path"),
      };
    case "write":
      return {
        icon: "edit",
        label: "写入文件",
        target: string("path", "file_path"),
      };
    case "grep":
    case "find":
    case "ls":
      return {
        icon: "search",
        label: "搜索项目",
        target: string("pattern", "path"),
      };
    default:
      return {
        icon: "tool",
        label: item.toolName || "工具",
        target: string("path", "command", "query"),
      };
  }
}
