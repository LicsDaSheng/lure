import { useMemo } from "react";
import { record, type ChatItem } from "../../lib/chat";
import { splitDiff } from "../../lib/split-diff";
import { SplitDiffTable } from "./split-diff-table";
import { CopyButton } from "./copy-button";
import { ToolDetails } from "./tool-details";

// 参数只描述替换片段，不能据此推断真实文件行号。
function preview(args?: string): string[] {
  if (!args) return [];
  let input;
  try {
    input = record(JSON.parse(args));
  } catch {
    return [];
  }
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  return edits.flatMap((raw, index) => {
    const { oldText, newText } = record(raw);
    if (
      typeof oldText !== "string" ||
      typeof newText !== "string" ||
      oldText === newText
    )
      return [];
    const lines = (s: string) => (s ? s.split(/\r?\n/) : []);
    const before = lines(oldText),
      after = lines(newText);
    let start = 0,
      end = 0;
    const common = Math.min(before.length, after.length);
    while (start < common && before[start] === after[start]) start++;
    while (
      end < common - start &&
      before[before.length - 1 - end] === after[after.length - 1 - end]
    )
      end++;
    return [
      `@@ 替换 ${index + 1} @@`,
      ...before.slice(Math.max(0, start - 3), start).map((s) => " " + s),
      ...before.slice(start, before.length - end).map((s) => "-" + s),
      ...after.slice(start, after.length - end).map((s) => "+" + s),
      ...before
        .slice(before.length - end, before.length - end + 3)
        .map((s) => " " + s),
    ];
  });
}
export function EditDiff({ tool, file }: { tool: ChatItem; file: string }) {
  const rows = useMemo(
    () => (tool.editDiff ? tool.editDiff.split(/\r?\n/) : preview(tool.args)),
    [tool.editDiff, tool.args],
  );
  const split = useMemo(
    () => splitDiff(rows, !!tool.editDiff),
    [rows, tool.editDiff],
  );
  if (!rows.length) return <ToolDetails tool={tool} label="编辑文件" />;
  return (
    <div
      className="work-entry-detail"
      role="group"
      aria-label="编辑差异"
      tabIndex={0}
    >
      <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
        <strong>↳ diff</strong>
        <span className="text-success">+{split.additions}</span>
        <span className="text-error">−{split.deletions}</span>
        <span>split</span>
        <span
          className="flex h-1 w-14 overflow-hidden rounded"
          aria-hidden="true"
        >
          <i className="bg-success" style={{ flex: split.additions }} />
          <i className="bg-error" style={{ flex: split.deletions }} />
        </span>
        <span className="ml-auto">{tool.editDiff ? "" : "请求变更预览"}</span>
        <CopyButton text={rows.join("\n")} label="复制差异" />
      </div>
      <SplitDiffTable rows={split.rows} file={file} />
      {tool.text && (
        <div className="flex items-start justify-between gap-2 border-t border-border pt-1">
          <pre className="whitespace-pre-wrap break-words text-xs">
            {tool.text}
          </pre>
          <CopyButton text={tool.text} label="复制工具输出" />
        </div>
      )}
    </div>
  );
}
