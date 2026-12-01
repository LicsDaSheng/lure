import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { ArrowDown, RotateCcw, X } from "lucide-react";
import { Button } from "./ui/button";
import { openLink, saveClipboardImage } from "../lib/bridge";
import { pathLinkProvider } from "../lib/terminal-links";
import { Activity } from "../lib/activity";
import type { GridSize, Sessions } from "../lib/sessions";

export function terminalTheme(dark: boolean) {
  return dark
    ? {
        background: "#000000",
        foreground: "#f5f5f5",
        cursor: "#b4cbff",
        selectionBackground: "#b4cbff40",
        black: "#262626",
        red: "#f87171",
        green: "#4ade80",
        yellow: "#facc15",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#22d3ee",
        white: "#e5e5e5",
        brightBlack: "#737373",
        brightRed: "#fca5a5",
        brightGreen: "#86efac",
        brightYellow: "#fde047",
        brightBlue: "#93c5fd",
        brightMagenta: "#d8b4fe",
        brightCyan: "#67e8f9",
        brightWhite: "#ffffff",
      }
    : {
        background: "#fcfcfc",
        foreground: "#18181b",
        cursor: "#26384e",
        selectionBackground: "#253f6333",
        black: "#18181b",
        red: "#b91c1c",
        green: "#15803d",
        yellow: "#a16207",
        blue: "#1d4ed8",
        magenta: "#7e22ce",
        cyan: "#0e7490",
        white: "#d4d4d8",
        brightBlack: "#71717a",
        brightRed: "#dc2626",
        brightGreen: "#16a34a",
        brightYellow: "#ca8a04",
        brightBlue: "#2563eb",
        brightMagenta: "#9333ea",
        brightCyan: "#0891b2",
        brightWhite: "#f4f4f5",
      };
}
interface Props {
  path: string;
  active: boolean;
  dark: boolean;
  sessions: Sessions;
  onClose: () => void;
  onWorking: (path: string, working: boolean) => void;
  onError: (message: string) => void;
}
export function TerminalPane({
  path,
  active,
  dark,
  sessions,
  onClose,
  onWorking,
  onError,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const activity = useRef(new Activity());
  const [scrolled, setScrolled] = useState(false);
  const callbacks = useRef({ onWorking, onError });
  callbacks.current = { onWorking, onError };
  const size = (): GridSize => {
    const term = terminal.current!;
    const canvas = host.current
      ?.querySelector(".xterm-screen")
      ?.getBoundingClientRect();
    return {
      columns: term.cols,
      rows: term.rows,
      pixelWidth: Math.min(65535, Math.round(canvas?.width ?? 0)),
      pixelHeight: Math.min(65535, Math.round(canvas?.height ?? 0)),
    };
  };
  useEffect(() => {
    const term = new Terminal({
      fontFamily:
        'ui-monospace, "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 10000,
      cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
      theme: terminalTheme(dark),
      allowProposedApi: false,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: (event, text) => {
          if (event.metaKey || event.ctrlKey)
            void openLink(text, path).catch((error) =>
              callbacks.current.onError(String(error)),
            );
        },
      },
    });
    const fitter = new FitAddon();
    term.loadAddon(fitter);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (event.metaKey || event.ctrlKey)
          void openLink(uri, path).catch((error) =>
            callbacks.current.onError(String(error)),
          );
      }),
    );
    term.open(host.current!);
    terminal.current = term;
    fit.current = fitter;
    fitter.fit();
    const write = (text: string) => {
      void sessions.write(path, text);
    };
    const subscriptions = [
      term.registerLinkProvider(
        pathLinkProvider(term, path, (error) =>
          callbacks.current.onError(error),
        ),
      ),
      term.onData((text) => {
        term.scrollToBottom();
        write(text);
      }),
      term.onBinary((text) => {
        void sessions.write(
          path,
          Uint8Array.from(text, (c) => c.charCodeAt(0)),
        );
      }),
      term.onResize(() => {
        void sessions.resize(path, size());
      }),
      term.onScroll(() =>
        setScrolled(
          term.buffer.active.type === "normal" &&
            term.buffer.active.viewportY < term.buffer.active.baseY,
        ),
      ),
      term.parser.registerOscHandler(7501, (payload) => {
        const reply = activity.current.handle(payload);
        if (reply) write(reply);
        callbacks.current.onWorking(path, activity.current.working);
        return true;
      }),
      term.parser.registerOscHandler(133, (payload) => {
        if (payload.split(";")[0] === "A") {
          activity.current.prompt();
          callbacks.current.onWorking(path, activity.current.working);
        }
        return false;
      }),
      term.parser.registerEscHandler({ final: "c" }, () => {
        activity.current.reset();
        callbacks.current.onWorking(path, false);
        return false;
      }),
    ];
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || event.isComposing) return true;
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        ["n", "r"].includes(event.key.toLowerCase())
      ) {
        event.preventDefault();
        write(event.key.toLowerCase() === "n" ? "/new\r" : "/resume\r");
        return false;
      }
      if (event.shiftKey && event.key === "Enter") {
        event.preventDefault();
        write("\x1b[13;2u");
        return false;
      }
      return true;
    });
    const observer = new ResizeObserver(() => {
      if (host.current?.clientWidth && host.current?.clientHeight) fitter.fit();
    });
    observer.observe(host.current!);
    let disposed = false;
    const paste = (event: ClipboardEvent) => {
      if (!event.clipboardData) return;
      const image = [...event.clipboardData.items]
        .find((item) => item.type.startsWith("image/"))
        ?.getAsFile();
      const text = event.clipboardData.getData("text/plain");
      if (!image && !text) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (image) {
        if (image.size > 16 * 1024 * 1024) {
          callbacks.current.onError("剪贴板图片超过 16 MiB");
          return;
        }
        const generation = sessions.get(path)?.id;
        void image
          .arrayBuffer()
          .then((bytes) =>
            saveClipboardImage(new Uint8Array(bytes), image.type),
          )
          .then((imagePath) => {
            if (!disposed && sessions.get(path)?.id === generation)
              term.paste(imagePath);
          })
          .catch((error) => callbacks.current.onError(String(error)));
      } else term.paste(text.replaceAll("\x1b", ""));
    };
    const element = host.current!;
    element.addEventListener("paste", paste, true);
    void sessions.open(path, size(), (bytes) => term.write(bytes));
    term.focus();
    return () => {
      disposed = true;
      element.removeEventListener("paste", paste, true);
      observer.disconnect();
      subscriptions.forEach((item) => item.dispose());
      term.dispose();
      terminal.current = null;
    };
    // 终端实例跨首页、主题和项目切换保留；仅关闭项目时卸载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, sessions]);
  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = terminalTheme(dark);
  }, [dark]);
  useEffect(() => {
    if (active) {
      fit.current?.fit();
      terminal.current?.focus();
    }
  }, [active]);
  const session = sessions.get(path);
  const retry = () => {
    activity.current.reset();
    onWorking(path, false);
    void sessions
      .restart(path, size(), (bytes) => terminal.current?.write(bytes))
      .catch((error) => onError(String(error)));
  };
  return (
    <section
      aria-label="Pi 终端"
      className={active ? "absolute inset-0 p-2" : "hidden"}
      aria-hidden={!active}
    >
      <div ref={host} className="h-full w-full" />
      <div className="absolute right-3 top-3 z-10 flex gap-2">
        {scrolled && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => terminal.current?.scrollToBottom()}
          >
            <ArrowDown />
            回到底部
          </Button>
        )}
        <Button
          size="icon"
          variant="outline"
          aria-label="停止 Pi 并返回首页"
          title="停止 Pi 并返回首页"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      {session && session.status !== "running" && (
        <div
          role="status"
          className="absolute bottom-5 left-1/2 z-10 w-[min(460px,90%)] -translate-x-1/2 rounded-xl border bg-card/95 p-4 shadow-lg"
        >
          <p className="font-medium">
            {session.status === "starting"
              ? "正在启动 Pi…"
              : session.status === "stopping"
                ? "正在回收终端…"
                : session.status === "exited"
                  ? `Pi 已退出 · 退出码 ${session.code}`
                  : "终端连接失败"}
          </p>
          {session.error && (
            <p className="mt-2 break-words text-xs text-muted-foreground">
              {session.error}
            </p>
          )}
          {["error", "exited"].includes(session.status) && (
            <Button className="mt-3" variant="outline" onClick={retry}>
              <RotateCcw />
              重新启动
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
