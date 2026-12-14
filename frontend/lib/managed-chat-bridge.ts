import { invoke } from "@tauri-apps/api/core";
import type { ChatBridge, ChatEvent, SessionList } from "./chat";

export type ActiveRun = {
  id: string;
  project: string;
  reference: string;
  title: string;
  isDraft: boolean;
  busy: boolean;
  ready: boolean;
};
type Poll = {
  active: ActiveRun[];
  events: [string, ChatEvent][];
  snapshotBusy: boolean;
  quotaStatus: string | null;
};

export function queryHistory(path: string, cursor?: string) {
  return invoke<SessionList>("query_project_sessions", { path, cursor });
}
export const closeChats = () => invoke("close_chats");

export function createManagedBridge() {
  type Binding = {
    id: string;
    receive: (event: ChatEvent) => void;
    ready: boolean;
    lastTouch?: number;
  };
  const bindings = new Map<string, Binding>();
  let visible: string | undefined;
  let generation = 0;
  let snapshotBusy = false;
  let quotaStatus: string | null = null;
  let active: ActiveRun[] = [];
  let inFlight: Promise<void> | undefined;
  let registered: [string, number] | undefined;
  let onStatus: ((active: ActiveRun[]) => void) | undefined;
  const poll = () => {
    if (inFlight) return inFlight;
    const id = visible && bindings.get(visible)?.id;
    const view: [string, number] | undefined = id
      ? [id, generation]
      : undefined;
    const receivers = [...bindings];
    inFlight = invoke<Poll>("poll_chats", { view })
      .then((result) => {
        registered = view;
        snapshotBusy = result.snapshotBusy;
        if (JSON.stringify(active) !== JSON.stringify(result.active)) {
          active = result.active;
          onStatus?.(active);
        }
        for (const [client, binding] of receivers) {
          if (bindings.get(client) !== binding) continue;
          const run = result.active.find((run) => run.id === binding.id);
          if (run?.ready && !binding.ready) {
            binding.ready = true;
            binding.receive({ kind: "started" });
          }
          let terminal = false;
          for (const [owner, event] of result.events) {
            if (owner !== binding.id || event.kind === "started") continue;
            if (
              event.kind === "rpc" &&
              event.epoch &&
              (event.epoch !== generation || client !== visible)
            )
              continue;
            terminal ||= event.kind === "sleeping" || event.kind === "cleaned";
            binding.receive(event);
          }
          const status = result.quotaStatus ?? null;
          if (
            status !== quotaStatus &&
            run?.ready &&
            view?.[0] === binding.id &&
            view[1] === generation &&
            visible === client &&
            bindings.get(client) === binding
          ) {
            quotaStatus = status;
            binding.receive({ kind: "quotaStatus", text: status });
          }
          if (!run && bindings.get(client) === binding) {
            bindings.delete(client);
            if (!terminal) binding.receive({ kind: "cleaned" });
          }
        }
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  };
  const bridge: ChatBridge = {
    managed: true,
    async start(client, path, receive, reference) {
      if (!reference) throw new Error("请选择已保存的 Pi 会话");
      const id = await invoke<string>("open_history_chat", { path, reference });
      bindings.set(client, { id, receive, ready: false });
    },
    async send(client, command) {
      const binding = bindings.get(client);
      if (!binding) throw new Error("LURE_NO_WRITE: 连接已关闭，命令未提交");
      const view = generation;
      if (command.type === "get_messages") {
        const until = performance.now() + 28_000;
        while (
          visible === client &&
          view === generation &&
          performance.now() < until
        ) {
          await poll();
          if (visible !== client || view !== generation) break;
          if (
            registered?.[0] === binding.id &&
            registered[1] === view &&
            !snapshotBusy
          )
            return invoke("managed_send", {
              id: binding.id,
              command,
              generation: view,
            });
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        throw new Error("正文视图已切换或同步超时");
      }
      await invoke("managed_send", { id: binding.id, command });
    },
    setView(client) {
      visible = client;
      quotaStatus = null;
      return ++generation;
    },
    touch(client) {
      const binding = bindings.get(client);
      const now = performance.now();
      if (
        !binding ||
        (binding.lastTouch !== undefined && now - binding.lastTouch < 200)
      )
        return;
      binding.lastTouch = now;
      void invoke("touch_chat", { id: binding.id }).catch(() => {});
    },
    async stageImage(file) {
      const id = await invoke<string>("begin_clipboard_image", {
        size: file.size,
        mime: file.type,
      });
      try {
        const chunk = 64 * 1024;
        for (let offset = 0; offset < file.size; offset += chunk) {
          const bytes = new Uint8Array(
            await file.slice(offset, offset + chunk).arrayBuffer(),
          );
          const data = btoa(String.fromCharCode(...bytes));
          await invoke("write_clipboard_image", { id, offset, data });
        }
        await invoke("finish_clipboard_image", { id });
        return id;
      } catch (error) {
        await invoke("release_clipboard_image", { id }).catch(() => {});
        throw error;
      }
    },
    promoteImage: (id) => invoke<string>("promote_clipboard_image", { id }),
    releaseImage: (id) => invoke<void>("release_clipboard_image", { id }),
    async stop(client) {
      const binding = bindings.get(client);
      if (binding) {
        await invoke("stop_chat", { id: binding.id });
        bindings.delete(client);
      }
    },
  };
  return {
    bridge,
    watch(
      callback: (runs: ActiveRun[]) => void,
      report: (error: unknown) => void,
    ) {
      onStatus = callback;
      callback(active);
      let cancelled = false;
      let timer: ReturnType<typeof setTimeout>;
      const next = () => {
        void poll()
          .catch(report)
          .finally(() => {
            if (!cancelled)
              timer = setTimeout(
                next,
                bindings.size || active.length ? 60 : 500,
              );
          });
      };
      next();
      return () => {
        cancelled = true;
        clearTimeout(timer);
        onStatus = undefined;
      };
    },
  };
}
