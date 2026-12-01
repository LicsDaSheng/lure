import { MessageSquare, Terminal } from "lucide-react";
import type { Project } from "../lib/bridge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";
export type WorkspaceMode = "terminal" | "chat";
export function ModePicker({
  project,
  onCancel,
  onSelect,
}: {
  project: Project | null;
  onCancel: () => void;
  onSelect: (mode: WorkspaceMode) => void;
}) {
  return (
    <Dialog
      open={project !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent>
        <DialogTitle className="pr-6 text-base font-semibold">
          打开项目 · {project?.name}
        </DialogTitle>
        <DialogDescription className="mt-2 text-xs leading-relaxed text-muted-foreground">
          选择本次工作区的交互方式。同一项目只运行一种模式，关闭后可重新选择。
        </DialogDescription>
        <div className="mt-5 grid gap-3">
          <button
            type="button"
            onClick={() => onSelect("terminal")}
            className="group flex items-start gap-3 rounded-xl border bg-background p-4 text-left outline-none transition-colors hover:border-primary/50 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="rounded-lg border bg-card p-2 text-muted-foreground">
              <Terminal size={18} />
            </span>
            <span>
              <span className="block font-medium">终端模式</span>
              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                使用 Pi 原生 TUI，保留终端操作与扩展交互体验。
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => onSelect("chat")}
            className="group flex items-start gap-3 rounded-xl border bg-background p-4 text-left outline-none transition-colors hover:border-primary/50 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="rounded-lg border bg-card p-2 text-muted-foreground">
              <MessageSquare size={18} />
            </span>
            <span>
              <span className="block font-medium">对话模式</span>
              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                图形化消息、流式回复与工具详情，通过 Pi RPC 运行。
              </span>
            </span>
          </button>
        </div>
        <p className="mt-4 text-[11px] text-muted-foreground">
          两种模式不自动共享上下文。自定义 TUI 界面请使用终端模式。
        </p>
      </DialogContent>
    </Dialog>
  );
}
