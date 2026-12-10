import stripAnsi from "strip-ansi";
import type { ChatItem } from "../../lib/chat";
import { CopyButton } from "./copy-button";

/** 只展示 Pi RPC 提供的命令与结果，不执行命令或模拟交互式终端。 */
export function ShellTranscript({
  command,
  tool,
}: {
  command: string;
  tool: ChatItem;
}) {
  return (
    <div
      role="group"
      aria-label="Shell 执行记录"
      tabIndex={0}
      className="work-entry-detail font-mono text-xs leading-6"
    >
      <pre aria-label="命令" className="whitespace-pre-wrap break-words">
        <span aria-hidden="true" className="select-none text-primary">
          ${" "}
        </span>
        <code>{command || tool.args || "未提供命令"}</code>
      </pre>
      <div className="flex min-w-0 items-start justify-between gap-2 border-t border-border pt-1">
        <pre
          aria-label="命令输出"
          className="min-w-0 flex-1 whitespace-pre-wrap break-words"
        >
          <samp>
            {tool.text
              ? stripAnsi(tool.text)
              : tool.toolStatus === "running"
                ? "等待工具输出…"
                : "未返回输出"}
          </samp>
        </pre>
        {tool.text && <CopyButton text={tool.text} label="复制工具输出" />}
      </div>
    </div>
  );
}
