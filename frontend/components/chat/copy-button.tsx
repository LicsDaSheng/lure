import { createContext, useContext, useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "../ui/button";
export const CopyReadyContext = createContext(true);

export function CopyButton({ text, label }: { text: string; label: string }) {
  const ready = useContext(CopyReadyContext);
  const scope = text.includes("已省略其余内容") ? "复制可见片段" : label;
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  if (!ready) return null;
  return (
    <span className="chat-copy-action inline-flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={scope}
        title={state === "copied" ? "已复制" : scope}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("error");
          }
        }}
      >
        {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
      </Button>
      {state !== "idle" && (
        <span role="status" className="text-[11px] text-muted-foreground">
          {state === "copied" ? "已复制" : "复制失败，请手动选择"}
        </span>
      )}
    </span>
  );
}
