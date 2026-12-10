import type { ReactNode } from "react";
import type { ChatItem } from "../../lib/chat";
import { CopyButton } from "./copy-button";
export function ToolDetails({
  tool,
  label,
  children,
}: {
  tool: ChatItem;
  label: string;
  children?: ReactNode;
}) {
  const detail = tool.text;
  return (
    <div
      className="work-entry-detail"
      role="group"
      aria-label={`${label}详情`}
      tabIndex={0}
    >
      {tool.args && (
        <div>
          <p className="mb-1 text-[11px] text-muted-foreground">输入</p>
          <pre className="whitespace-pre-wrap break-all font-mono text-xs">
            {tool.args}
          </pre>
        </div>
      )}
      <div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-muted-foreground">输出</span>
          {detail && <CopyButton text={detail} label="复制工具输出" />}
        </div>
        {children ?? (
          <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6">
            {detail ||
              (tool.toolStatus === "running" ? "等待工具输出…" : "未返回输出")}
          </pre>
        )}
      </div>
    </div>
  );
}
