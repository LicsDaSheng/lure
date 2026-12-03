import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minus, X } from "lucide-react";
import { isMacOS } from "../lib/platform";

export function WindowControls({
  onError,
}: {
  onError: (message: string) => void;
}) {
  if (isMacOS()) {
    return (
      <div
        className="native-window-controls"
        aria-hidden="true"
        data-tauri-drag-region
      />
    );
  }
  const run = (action: "close" | "minimize" | "toggleMaximize") => {
    void Promise.resolve()
      .then(() => getCurrentWindow()[action]())
      .catch((reason) => onError(String(reason)));
  };
  return (
    <div className="window-controls" aria-label="窗口控制">
      <button
        className="window-close"
        aria-label="关闭窗口"
        title="关闭窗口"
        onClick={() => run("close")}
      >
        <X />
      </button>
      <button
        className="window-minimize"
        aria-label="最小化窗口"
        title="最小化窗口"
        onClick={() => run("minimize")}
      >
        <Minus />
      </button>
      <button
        className="window-maximize"
        aria-label="最大化或还原窗口"
        title="最大化或还原窗口"
        onClick={() => run("toggleMaximize")}
      >
        <Maximize2 />
      </button>
    </div>
  );
}
