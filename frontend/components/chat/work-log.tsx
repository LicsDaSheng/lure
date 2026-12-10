import { memo, useId, useState } from "react";
import {
  Brain,
  ChevronRight,
  CircleAlert,
  FilePenLine,
  FileText,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import type { Activity } from "../../lib/chat-timeline";
import { toolPresentation } from "../../lib/chat-timeline";
import { EditDiff } from "./edit-diff";
import { ShellTranscript } from "./shell-transcript";
import { Markdown } from "./markdown";
import { ToolDetails } from "./tool-details";
import { ReadFileDetails } from "./read-file-details";
const icons = {
  file: FileText,
  edit: FilePenLine,
  search: Search,
  terminal: Terminal,
  tool: Wrench,
};
function ToolEntry({
  tool,
  path,
}: {
  path: string;
  tool: Extract<Activity, { kind: "tool" }>["item"];
}) {
  const imageResult =
    tool.toolName?.toLowerCase() === "read" && !!tool.imageOutput;
  const [choice, setOpen] = useState<boolean>();
  const open = choice ?? imageResult;
  const id = useId();
  const { icon, label, target } = toolPresentation(tool);
  const Icon = icons[icon as keyof typeof icons];

  return (
    <article
      className="work-entry"
      aria-label={[label, target].filter(Boolean).join(" ")}
    >
      <button
        type="button"
        className="work-entry-heading w-full rounded text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={`${open ? "收起" : "展开"}工具详情：${label} ${target}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          aria-hidden="true"
          size={14}
          className={open ? "shrink-0 rotate-90" : "shrink-0"}
        />
        <Icon size={14} className="shrink-0 text-tool-call" />
        <span
          className="work-entry-title"
          title={[label, target].filter(Boolean).join(" ")}
        >
          {label}
          {target && (
            <>
              {" "}
              <span className="font-mono text-xs">{target}</span>
            </>
          )}
        </span>
        {tool.toolStatus === "error" && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-error">
            <CircleAlert size={13} />
            失败
          </span>
        )}
        {tool.toolStatus === "running" && (
          <span className="ml-auto shrink-0 text-[11px] text-info">执行中</span>
        )}
        {tool.toolStatus === "pending" && (
          <span className="ml-auto shrink-0 text-[11px] text-warning">
            未确认
          </span>
        )}
        {tool.toolStatus === "success" && (
          <span className="ml-auto shrink-0 text-[11px] text-success">
            已完成
          </span>
        )}
      </button>
      <div id={id} hidden={!open}>
        {open &&
          (imageResult ? (
            target ? (
              <ReadFileDetails
                key={JSON.stringify([path, target])}
                project={path}
                file={target}
              />
            ) : (
              <p role="alert">无法预览图片：缺少文件路径</p>
            )
          ) : tool.toolName?.toLowerCase() === "edit" ? (
            <EditDiff tool={tool} file={target} />
          ) : tool.toolName?.toLowerCase() === "bash" ? (
            <ShellTranscript command={target} tool={tool} />
          ) : (
            <ToolDetails tool={tool} label={label} />
          ))}
      </div>
    </article>
  );
}
export const WorkLog = memo(
  function WorkLog({
    activity,
    path,
    onError,
  }: {
    activity: Activity;
    path: string;
    onError: (error: string) => void;
  }) {
    if (activity.kind === "thinking") {
      return (
        <article
          aria-label="思考过程"
          className="work-entry flex items-start gap-1.5 [&>.chat-markdown]:flex-1 [&>.chat-markdown]:text-xs [&>.chat-markdown]:leading-6"
        >
          <Brain
            size={14}
            aria-hidden="true"
            className="mt-[5px] shrink-0 text-thinking"
          />
          <Markdown text={activity.text} path={path} onError={onError} />
        </article>
      );
    }
    return <ToolEntry tool={activity.item} path={path} />;
  },
  (a, b) =>
    a.path === b.path &&
    a.onError === b.onError &&
    a.activity.id === b.activity.id &&
    a.activity.kind === b.activity.kind &&
    (a.activity.kind === "tool" && b.activity.kind === "tool"
      ? a.activity.item === b.activity.item
      : a.activity.kind === "thinking" &&
        b.activity.kind === "thinking" &&
        a.activity.text === b.activity.text),
);
