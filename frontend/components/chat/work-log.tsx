import { memo, useId } from "react";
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
import { useDisclosure } from "./reading-state";
import { CopyButton } from "./copy-button";
const icons = {
  file: FileText,
  edit: FilePenLine,
  search: Search,
  terminal: Terminal,
  tool: Wrench,
};
function WorkEntry({ activity }: { activity: Activity }) {
  const [open, setOpen] = useDisclosure("entry:" + activity.id);
  const detailsId = useId();
  const tool = activity.kind === "tool" ? activity.item : undefined;
  const presentation = toolPresentation(tool ?? {});
  const Icon = tool ? icons[presentation.icon as keyof typeof icons] : Brain;
  const label = tool ? presentation.label : "思考过程";
  const target = tool ? presentation.target : "";
  const detail =
    tool?.text ?? (activity.kind === "thinking" ? activity.text : "");
  return (
    <div className="work-entry">
      <button
        data-chat-disclosure
        type="button"
        className="work-entry-toggle"
        aria-label={[label, target].filter(Boolean).join(" ")}
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
      >
        <Icon
          size={14}
          className={
            tool ? "shrink-0 text-tool-call" : "shrink-0 text-thinking"
          }
        />
        <span className="shrink-0">{label}</span>
        <span className="min-w-0 truncate font-mono text-xs" title={target}>
          {target}
        </span>
        {tool?.toolStatus === "error" && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-error">
            <CircleAlert size={13} />
            失败
          </span>
        )}
        {tool?.toolStatus === "running" && (
          <span className="ml-auto shrink-0 text-[11px] text-info">执行中</span>
        )}
        {tool?.toolStatus === "pending" && (
          <span className="ml-auto shrink-0 text-[11px] text-warning">
            未确认
          </span>
        )}
        <ChevronRight
          size={12}
          className={`ml-auto shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && (
        <div id={detailsId} className="work-entry-detail">
          {tool?.args && (
            <div>
              <p className="mb-1 text-[11px] text-muted-foreground">输入</p>
              <pre className="whitespace-pre-wrap break-all font-mono text-xs">
                {tool.args}
              </pre>
            </div>
          )}
          <div>
            <div className="flex items-center justify-between">
              {tool && (
                <span className="text-[11px] text-muted-foreground">输出</span>
              )}
              {detail && (
                <CopyButton
                  text={detail}
                  label={tool ? "复制工具输出" : "复制思考内容"}
                />
              )}
            </div>
            <pre
              className={`whitespace-pre-wrap break-words text-xs leading-6 ${tool ? "font-mono" : "font-sans"}`}
            >
              {detail ||
                (tool?.toolStatus === "running"
                  ? "等待工具输出…"
                  : "未返回输出")}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
export const WorkLog = memo(
  function WorkLog({ activities }: { activities: Activity[] }) {
    const [open, setOpen] = useDisclosure("group:" + activities[0]?.id);
    const id = useId();
    const tools = activities.filter((a) => a.kind === "tool");
    const running = tools.some((a) => a.item.toolStatus === "running");
    const failed = tools.filter((a) => a.item.toolStatus === "error").length;
    const pending = tools.some((a) => a.item.toolStatus === "pending");
    const last = activities.at(-1);
    const preview =
      last?.kind === "tool" ? toolPresentation(last.item) : undefined;
    const [status, statusColor] = failed
      ? [`${failed} 项失败`, "text-error"]
      : running
        ? ["执行中", "text-info"]
        : pending
          ? ["结果未确认", "text-warning"]
          : tools.length
            ? ["已完成", "text-success"]
            : ["思考", "text-thinking"];
    return (
      <section aria-label="执行记录" className="work-log">
        <button
          data-chat-disclosure
          type="button"
          className="work-log-toggle"
          aria-label={`${open ? "收起" : "展开"}执行记录（${activities.length} 项）`}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight
            size={13}
            className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          />
          <span>执行记录</span>
          <span className="tabular-nums">{activities.length}</span>
          <span className={`ml-auto text-[11px] ${statusColor}`}>{status}</span>
        </button>
        {!open && (
          <div className="work-log-preview" title={preview?.target}>
            {preview ? (
              <>
                <span>{preview.label}</span>
                <span className="truncate font-mono text-xs">
                  {preview.target}
                </span>
              </>
            ) : (
              <>
                <Brain size={13} />
                <span className="truncate">
                  {last?.kind === "thinking"
                    ? last.text.split("\n").filter(Boolean).at(-1)
                    : "处理请求"}
                </span>
              </>
            )}
          </div>
        )}
        {open && (
          <div id={id} className="work-log-list">
            {activities.map((activity) => (
              <WorkEntry key={activity.id} activity={activity} />
            ))}
          </div>
        )}
      </section>
    );
  },
  (a, b) =>
    a.activities.length === b.activities.length &&
    a.activities.every((item, index) => {
      const next = b.activities[index];
      return (
        item.id === next.id &&
        item.kind === next.kind &&
        (item.kind === "tool" && next.kind === "tool"
          ? item.item === next.item
          : item.kind === "thinking" &&
            next.kind === "thinking" &&
            item.text === next.text)
      );
    }),
);
