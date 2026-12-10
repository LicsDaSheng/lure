import {
  CHAT_IMAGE_TYPES,
  MAX_CHAT_IMAGES,
  MAX_CHAT_IMAGE_BYTES,
} from "./chat-images";
import { plainExtensionStatus } from "./extension-status";

export type RpcRecord = Record<string, unknown>;
export type ChatEvent =
  | { kind: "started" | "cleaned" }
  | { kind: "rpc"; record: RpcRecord; epoch?: number }
  | { kind: "exited"; code: number }
  | { kind: "error" | "warning"; message: string };
export interface SessionSummary {
  id: string;
  reference: string;
  cwd: string;
  name?: string;
  summary: string;
  created: string;
  modified: number;
  messageCount: number;
}
export interface SessionList {
  sessions: SessionSummary[];
  skipped: number;
  currentReference?: string;
}
export interface SessionSnapshot {
  epoch?: number;
  cancelled: boolean;
  state: RpcRecord;
  messages: unknown[] | null;
  error?: string;
}
export interface ReadingState {
  top: number;
  following: boolean;
}
export interface ChatBridge {
  start(
    id: string,
    path: string,
    receive: (event: ChatEvent) => void,
  ): Promise<void>;
  send(id: string, command: RpcRecord): Promise<void>;
  stop(id: string): Promise<void>;
  saveImage?(file: File): Promise<string>;
  list?(id: string): Promise<SessionList>;
  change?(
    id: string,
    reference: string | null,
    stop: boolean,
  ): Promise<SessionSnapshot>;
}
export interface ChatItem {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  thinking?: string;
  toolName?: string;
  imageOutput?: boolean;
  editDiff?: string;
  args?: string;
  toolStatus?: "pending" | "running" | "success" | "error";
  streaming?: boolean;
  copyReady?: boolean;
  completion?: "complete" | "interrupted" | "error";
  delivery?: "sending" | "sent" | "failed";
  blocks?: Record<number, { type: string; text: string; toolCallId?: string }>;
}
export interface UiRequest {
  id: string;
  method: string;
  title: string;
  message: string;
  options: string[];
  placeholder: string;
  value: string;
  expiresAt?: number;
}
export interface PiModel extends RpcRecord {
  provider: string;
  id: string;
  name?: string;
}
function parseModel(value: unknown): PiModel | null {
  const m = record(value);
  return text(m.provider) && text(m.id) ? (m as PiModel) : null;
}
const modelCommand = (type: string) =>
  type === "get_available_models" || type === "set_model";
interface Pending {
  modelRevision: number;
  type: string;
  timer: ReturnType<typeof setTimeout>;
  version: number;
  item?: string;
}
export interface DraftImage {
  id: string;
  file: File;
  savedPath?: string;
}
interface ChatDraft {
  draft: string;
  images: DraftImage[];
}
export interface ChatSession extends ChatDraft {
  models: PiModel[];
  model: PiModel | null;
  modelsLoading: boolean;
  modelSwitching: boolean;
  modelError?: string;
  modelRevision: number;
  epoch: number;
  sessionKey: string;
  sessionName?: string;
  history?: SessionList;
  historyLoading: boolean;
  historyError?: string;
  operation?: string;
  reading: ReadingState;
  saved: Map<string, ChatDraft & { reading: ReadingState }>;
  id: string;
  status: "starting" | "loading" | "ready" | "error" | "exited" | "stopping";
  alive: boolean;
  busy: boolean;
  completedTurns: number;
  steering?: string;
  steerError?: string;
  items: ChatItem[];
  requests: UiRequest[];
  steerDraft?: ChatDraft;
  imageError?: string;
  imageSaving?: symbol;
  error?: string;
  notice?: string;
  code?: number;
  stateLoaded: boolean;
  historyLoaded: boolean;
  activeMessage?: string;
  pendingUser?: string;
  version: number;
  pending: Map<string, Pending>;
  expiry: Map<string, ReturnType<typeof setTimeout>>;
}
export function record(value: unknown): RpcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RpcRecord)
    : {};
}
export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
export function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((block) => {
      const b = record(block);
      return b.type === "text"
        ? text(b.text)
        : b.type === "image"
          ? "[图片内容]"
          : "";
    })
    .filter(Boolean)
    .join("\n");
}
// 仅记录输出是否含图片，不保存 RPC 图片编码。
function imageOutput(content: unknown): boolean {
  return (
    Array.isArray(content) && content.some((b) => record(b).type === "image")
  );
}
export function messageBlocks(
  content: unknown,
): NonNullable<ChatItem["blocks"]> {
  if (typeof content === "string")
    return { 0: { type: "text", text: content } };
  if (!Array.isArray(content)) return {};
  return Object.fromEntries(
    content.map((raw, index) => {
      const block = record(raw);
      return [
        index,
        {
          type: block.type === "image" ? "text" : text(block.type),
          text:
            block.type === "thinking"
              ? text(block.thinking)
              : block.type === "image"
                ? "[图片内容]"
                : text(block.text),
          ...(block.type === "toolCall" ? { toolCallId: text(block.id) } : {}),
        },
      ];
    }),
  );
}
function completion(message: RpcRecord): ChatItem["completion"] {
  return message.stopReason === "aborted"
    ? "interrupted"
    : message.stopReason === "error"
      ? "error"
      : message.stopReason === "stop"
        ? "complete"
        : undefined;
}
function historyItems(messages: unknown): ChatItem[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .flatMap((message, index) => {
      const m = record(message);
      const role = m.role;
      if (role === "user" || role === "assistant") {
        const thinking = Array.isArray(m.content)
          ? m.content
              .filter((b) => record(b).type === "thinking")
              .map((b) => text(record(b).thinking))
              .join("\n")
          : "";
        const result: ChatItem[] = [
          {
            id:
              typeof m.timestamp === "number"
                ? role + ":" + m.timestamp
                : "history:" + index,
            role,
            copyReady: true,
            text: contentText(m.content),
            thinking,
            ...(role === "assistant"
              ? { blocks: messageBlocks(m.content), completion: completion(m) }
              : {}),
          },
        ];
        if (role === "assistant" && Array.isArray(m.content))
          for (const block of m.content) {
            const b = record(block);
            if (b.type === "toolCall")
              result.push({
                id: "tool:" + text(b.id),
                role: "tool",
                text: "",
                toolName: text(b.name),
                args: JSON.stringify(b.arguments, null, 2),
                toolStatus: "pending",
              });
          }
        return result;
      }
      if (role === "toolResult")
        return [
          {
            id: "tool:" + text(m.toolCallId),
            role: "tool" as const,
            text: contentText(m.content),
            imageOutput: imageOutput(m.content),
            editDiff: text(record(m.details).diff) || undefined,
            toolName: text(m.toolName),
            toolStatus: m.isError ? ("error" as const) : ("success" as const),
          },
        ];
      return [];
    })
    .reduce<ChatItem[]>((items, item) => {
      const index = items.findIndex((old) => old.id === item.id);
      if (index < 0) items.push(item);
      else items[index] = { ...items[index], ...item };
      return items;
    }, []);
}
export class ChatSessions {
  private entries = new Map<string, ChatSession>();
  private starting = new Map<string, Promise<void>>();
  private listeners = new Map<string, Set<() => void>>();
  private frames = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(
    private bridge: ChatBridge,
    private changed: () => void,
  ) {}
  get(path: string) {
    return this.entries.get(path);
  }
  subscribe(path: string, listener: () => void) {
    const set = this.listeners.get(path) ?? new Set();
    set.add(listener);
    this.listeners.set(path, set);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(path);
    };
  }
  private notify(path: string, meta = true, stream = false) {
    if (meta) this.changed();
    if (stream) {
      if (!this.frames.has(path))
        this.frames.set(
          path,
          setTimeout(() => {
            this.frames.delete(path);
            this.notify(path, false);
          }, 32),
        );
    } else this.listeners.get(path)?.forEach((listener) => listener());
  }
  private fail(path: string, s: ChatSession, error: unknown) {
    s.error = String(error);
    s.status = "error";
    this.notify(path);
  }
  async open(path: string) {
    if (this.entries.has(path)) return;
    const s: ChatSession = {
      models: [],
      model: null,
      modelsLoading: false,
      modelSwitching: false,
      modelRevision: 0,
      epoch: 0,
      sessionKey: "",
      historyLoading: false,
      reading: { top: 0, following: true },
      saved: new Map(),
      id: crypto.randomUUID(),
      status: "starting",
      alive: false,
      busy: false,
      items: [],
      requests: [],
      draft: "",
      images: [],
      stateLoaded: false,
      historyLoaded: false,
      version: 0,
      completedTurns: 0,
      pending: new Map(),
      expiry: new Map(),
    };
    this.entries.set(path, s);
    this.notify(path);
    try {
      const starting = this.bridge.start(s.id, path, (event) => {
        if (this.entries.get(path) !== s) return;
        if (event.kind === "started") {
          s.alive = true;
          s.status = "loading";
          this.notify(path);
          void this.request(path, s, { type: "get_state" });
          void this.request(path, s, { type: "get_messages" });
          void this.refreshModels(path);
        } else if (event.kind === "rpc") {
          if (event.epoch === undefined || event.epoch >= s.epoch)
            this.receive(path, s, record(event.record));
        } else if (event.kind === "error") this.fail(path, s, event.message);
        else if (event.kind === "warning") {
          s.notice = event.message;
          this.notify(path, false);
        } else if (event.kind === "exited") {
          s.alive = false;
          s.busy = false;
          s.status = "exited";
          s.code = event.code;
          s.items = s.items.map((item) =>
            item.streaming
              ? { ...item, streaming: false, completion: "interrupted" }
              : item.toolStatus === "running"
                ? { ...item, toolStatus: "pending" }
                : item,
          );
          this.clearPending(s);
          this.notify(path);
        }
      });
      this.starting.set(s.id, starting);
      await starting;
    } catch (error) {
      this.fail(path, s, error);
    } finally {
      this.starting.delete(s.id);
    }
  }
  private async request(
    path: string,
    s: ChatSession,
    command: RpcRecord,
    item?: string,
  ) {
    const id = crypto.randomUUID();
    const type = text(command.type);
    const timer = setTimeout(
      () => {
        if (this.entries.get(path) !== s || !s.pending.has(id)) return;
        s.pending.delete(id);
        if (type === "steer") {
          this.finishSteer(path, s, "响应超时，接收状态未确认，不会自动重发");
          return;
        }
        if (modelCommand(type)) {
          this.modelFailure(
            path,
            s,
            type,
            "模型请求响应超时，可重试或重新连接确认状态",
          );
          return;
        }
        this.fail(
          path,
          s,
          "Pi 请求响应超时；状态未确认，不会自动重发。可停止生成或重新连接。",
        );
      },
      type === "abort" ? 10000 : 30000,
    );
    s.pending.set(id, {
      type,
      timer,
      version: s.version,
      item,
      modelRevision: s.modelRevision,
    });
    try {
      await this.bridge.send(s.id, { ...command, id });
    } catch (error) {
      clearTimeout(timer);
      const wasPending = s.pending.delete(id);
      if (this.entries.get(path) !== s || !wasPending) return;
      if (type === "steer") {
        this.finishSteer(path, s, String(error));
        return;
      }
      if (modelCommand(type)) {
        this.modelFailure(path, s, type, String(error));
        return;
      }
      if (item) this.patch(s, item, { delivery: "failed" });
      this.fail(path, s, error);
    }
  }
  private finishSteer(path: string, s: ChatSession, error?: string) {
    if (!error) {
      if (s.draft === (s.steerDraft?.draft ?? s.steering)) s.draft = "";
      const sent = s.steerDraft?.images;
      if (sent) s.images = s.images.filter((image) => !sent.includes(image));
    }
    s.steering = undefined;
    s.steerDraft = undefined;
    s.steerError = error ? `补充消息发送失败：${error}` : undefined;
    this.notify(path, false);
  }
  private patch(s: ChatSession, id: string, change: Partial<ChatItem>) {
    s.items = s.items.map((item) =>
      item.id === id ? { ...item, ...change } : item,
    );
  }
  private receive(path: string, s: ChatSession, event: RpcRecord) {
    const type = event.type;
    if (s.operation && type !== "extension_ui_request") return;
    if (type === "response") {
      const id =
        text(event.id) ||
        [...s.pending].find(([, p]) => p.type === event.command)?.[0];
      const pending = id ? s.pending.get(id) : undefined;
      if (!pending) return;
      clearTimeout(pending.timer);
      s.pending.delete(id!);
      if (pending.type === "steer") {
        // 正文等待 Pi 的 user 消息事件；确认只代表 Pi 接收了请求。
        this.finishSteer(
          path,
          s,
          event.success === true
            ? undefined
            : text(event.error) || "Pi 拒绝了请求",
        );
        return;
      }
      if (event.success !== true) {
        if (modelCommand(pending.type)) {
          this.modelFailure(
            path,
            s,
            pending.type,
            text(event.error) || "Pi 拒绝了模型请求",
          );
          return;
        }
        if (pending.item && pending.version === s.version)
          this.patch(s, pending.item, { delivery: "failed" });
        // 请求拒绝不代表 Pi 进程退出；保留停止与恢复入口。
        this.fail(path, s, text(event.error) || "Pi 拒绝了请求");
        return;
      }
      if (
        pending.version !== s.version &&
        (pending.type === "get_state" || pending.type === "get_messages")
      )
        return;
      const data = record(event.data);
      if (pending.type === "get_available_models") {
        s.modelsLoading = false;
        s.models = Array.isArray(data.models)
          ? data.models.map(parseModel).filter((m): m is PiModel => m !== null)
          : [];
      }
      if (pending.type === "set_model") {
        s.modelSwitching = false;
        const model = parseModel(data);
        if (!model) {
          this.modelFailure(
            path,
            s,
            pending.type,
            "Pi 返回的模型无效，请重新查询",
          );
          return;
        }
        s.model = model;
      }
      if (pending.type === "get_state") {
        if (pending.modelRevision === s.modelRevision && !s.modelSwitching)
          s.model = parseModel(data.model);
        s.stateLoaded = true;
        this.applyIdentity(s, data);
        void this.refreshHistory(path);
        if (s.version === pending.version)
          s.busy = data.isStreaming === true || data.isCompacting === true;
      }
      if (pending.type === "get_messages") {
        s.historyLoaded = true;
        if (s.version === pending.version)
          s.items = historyItems(data.messages);
      }
      if (pending.item) this.patch(s, pending.item, { delivery: "sent" });
      if (pending.type === "prompt") {
        // prompt 响应可能早于对应的 user message_start；保留关联，
        // 由消息事件把乐观消息更新为 Pi 返回的正式消息，避免重复展示。
        void this.request(path, s, { type: "get_state" });
      }
      if (s.stateLoaded && s.historyLoaded && s.status === "loading")
        s.status = "ready";
      this.notify(path);
      return;
    }
    if (type === "agent_start") {
      s.busy = true;
      s.version++;
      // prompt 的最终响应可能直到整轮结束才返回，不能用短超时中断长工具任务。
      for (const pending of s.pending.values())
        if (pending.type === "prompt") clearTimeout(pending.timer);
      this.notify(path);
      return;
    }
    if (type === "agent_settled") {
      s.items = s.items.map((item) =>
        item.copyReady === false ? { ...item, copyReady: true } : item,
      );
      this.notify(path, false);
      return;
    }
    if (type === "agent_end") {
      s.busy = false;
      s.completedTurns++;
      if (s.activeMessage) this.patch(s, s.activeMessage, { streaming: false });
      s.items = s.items.map((item) =>
        item.toolStatus === "running"
          ? { ...item, toolStatus: "pending" }
          : item,
      );
      s.activeMessage = undefined;
      s.version++;
      for (const pending of s.pending.values())
        if (pending.item) this.patch(s, pending.item, { delivery: "sent" });
      this.notify(path);
      void this.request(path, s, { type: "get_state" });
      return;
    }
    if (type === "auto_compaction_start" || type === "compaction_start") {
      for (const pending of s.pending.values())
        if (pending.type === "prompt") clearTimeout(pending.timer);
      s.busy = true;
      s.notice = "Pi 正在整理上下文…";
      this.notify(path);
      return;
    }
    if (type === "auto_compaction_end" || type === "compaction_end") {
      s.notice = undefined;
      this.notify(path, false);
      void this.request(path, s, { type: "get_state" });
      return;
    }
    if (type === "auto_retry_start") {
      s.notice = "Pi 正在重试模型请求…";
      this.notify(path, false);
      return;
    }
    if (type === "auto_retry_end") {
      s.notice =
        event.success === false
          ? text(event.finalError) || "Pi 重试失败"
          : undefined;
      this.notify(path, false);
      return;
    }
    if (type === "message_start" || type === "message_end") {
      const message = record(event.message);
      if (message.role === "user") {
        const body = contentText(message.content);
        if (s.pendingUser) {
          this.patch(s, s.pendingUser, {
            ...(typeof message.timestamp === "number"
              ? { id: "user:" + message.timestamp }
              : {}),
            text: body,
            delivery: "sent",
          });
          s.pendingUser = undefined;
        } else if (type === "message_start")
          s.items = [
            ...s.items,
            {
              id:
                typeof message.timestamp === "number"
                  ? "user:" + message.timestamp
                  : crypto.randomUUID(),
              role: "user",
              copyReady: false,
              text: body,
            },
          ];
      } else if (message.role === "assistant") {
        if (type === "message_start" || !s.activeMessage) {
          s.activeMessage =
            typeof message.timestamp === "number"
              ? "assistant:" + message.timestamp
              : crypto.randomUUID();
          s.items = [
            ...s.items,
            {
              id: s.activeMessage,
              role: "assistant",
              copyReady: false,
              text: "",
              blocks: {},
              streaming: true,
            },
          ];
        }
        if (type === "message_end") {
          const thinking = Array.isArray(message.content)
            ? message.content
                .filter((b) => record(b).type === "thinking")
                .map((b) => text(record(b).thinking))
                .join("\n")
            : "";
          this.patch(s, s.activeMessage!, {
            text: contentText(message.content),
            thinking,
            blocks: messageBlocks(message.content),
            streaming: false,
            completion: completion(message),
          });
          if (message.stopReason === "error")
            s.error = text(message.errorMessage) || "模型请求失败";
          s.activeMessage = undefined;
        }
      }
      this.notify(path, false);
      return;
    }
    if (type === "message_update") {
      const delta = record(event.assistantMessageEvent);
      const kind = text(delta.type);
      if (
        ![
          "text_start",
          "text_delta",
          "text_end",
          "thinking_start",
          "thinking_delta",
          "thinking_end",
        ].includes(kind)
      )
        return;
      if (!s.activeMessage) {
        s.activeMessage = crypto.randomUUID();
        s.items = [
          ...s.items,
          {
            id: s.activeMessage,
            role: "assistant",
            copyReady: false,
            text: "",
            blocks: {},
            streaming: true,
          },
        ];
      }
      const item = s.items.find((item) => item.id === s.activeMessage)!;
      const index =
        typeof delta.contentIndex === "number" ? delta.contentIndex : 0;
      const blockType = kind.startsWith("thinking") ? "thinking" : "text";
      const blocks = { ...item.blocks };
      const previous = blocks[index]?.text ?? "";
      blocks[index] = {
        type: blockType,
        text: kind.endsWith("_start")
          ? ""
          : kind.endsWith("_delta")
            ? previous + text(delta.delta)
            : text(delta.content ?? delta.thinking) || previous,
      };
      const values = Object.entries(blocks)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, block]) => block);
      this.patch(s, item.id, {
        blocks,
        text: values
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n"),
        thinking: values
          .filter((b) => b.type === "thinking")
          .map((b) => b.text)
          .join("\n"),
      });
      this.notify(path, false, true);
      return;
    }
    if (
      [
        "tool_execution_start",
        "tool_execution_update",
        "tool_execution_end",
      ].includes(text(type))
    ) {
      const id = "tool:" + text(event.toolCallId);
      const old = s.items.find((item) => item.id === id);
      const result = record(event.result ?? event.partialResult);
      const update: ChatItem = {
        id,
        role: "tool",
        copyReady: false,
        text: contentText(result.content),
        imageOutput: imageOutput(result.content),
        editDiff: text(record(result.details).diff) || undefined,
        toolName: text(event.toolName) || old?.toolName,
        args: event.args ? JSON.stringify(event.args, null, 2) : old?.args,
        toolStatus:
          type === "tool_execution_end"
            ? event.isError
              ? "error"
              : "success"
            : "running",
      };
      if (old) this.patch(s, id, update);
      else s.items = [...s.items, update];
      this.notify(path, false, type === "tool_execution_update");
      return;
    }
    if (type === "extension_ui_request") this.extension(path, s, event);
  }
  private extension(path: string, s: ChatSession, event: RpcRecord) {
    const method = text(event.method);
    const id = text(event.id);
    if (["select", "confirm", "input", "editor"].includes(method) && id) {
      const timeout =
        typeof event.timeout === "number" && event.timeout !== 0
          ? Math.max(0, event.timeout)
          : undefined;
      const request: UiRequest = {
        id,
        method,
        title: text(event.title) || "Pi 需要你的回应",
        message: text(event.message),
        options: Array.isArray(event.options)
          ? event.options.filter((o): o is string => typeof o === "string")
          : [],
        placeholder: text(event.placeholder),
        value: text(event.prefill ?? event.text),
        expiresAt: timeout === undefined ? undefined : Date.now() + timeout,
      };
      s.requests = [...s.requests.filter((q) => q.id !== id), request];
      clearTimeout(s.expiry.get(id));
      if (timeout !== undefined)
        s.expiry.set(
          id,
          setTimeout(
            () => {
              void this.respond(path, id, { cancelled: true });
            },
            Math.min(timeout, 2147483647),
          ),
        );
    } else if (
      method === "notify" ||
      method === "setStatus" ||
      method === "setWorkingMessage"
    )
      s.notice =
        plainExtensionStatus(
          text(event.message ?? event.statusText ?? event.text),
        ) || undefined;
    else if (
      ![
        "setWidget",
        "setTitle",
        "setEditorText",
        "setFooter",
        "setHeader",
      ].includes(method)
    ) {
      s.notice = `对话模式不支持扩展交互「${method || "未知"}」，已取消；可关闭项目后使用终端模式。`;
      if (id)
        void this.bridge
          .send(s.id, { type: "extension_ui_response", id, cancelled: true })
          .catch((error) => this.fail(path, s, error));
    }
    this.notify(path);
  }
  private applyIdentity(s: ChatSession, state: RpcRecord) {
    const key = JSON.stringify([
      text(state.sessionFile),
      text(state.sessionId),
    ]);
    if (s.sessionKey !== key) {
      if (s.sessionKey)
        s.saved.set(s.sessionKey, {
          draft: s.draft,
          images: s.images,
          reading: s.reading,
        });
      const saved = s.saved.get(key);
      s.sessionKey = key;
      if (s.history) s.history = { ...s.history, currentReference: undefined };
      s.draft = saved?.draft ?? (s.saved.size ? "" : s.draft);
      s.images = saved?.images ?? (s.saved.size ? [] : s.images);
      s.imageError = undefined;
      s.reading = saved?.reading ?? { top: 0, following: true };
    }
    s.sessionName = text(state.sessionName) || undefined;
  }
  async refreshHistory(path: string) {
    const s = this.entries.get(path);
    if (
      !s ||
      !s.alive ||
      !s.stateLoaded ||
      !this.bridge.list ||
      s.historyLoading ||
      s.operation
    )
      return;
    const version = s.version;
    s.historyLoading = true;
    s.historyError = undefined;
    this.notify(path, false);
    try {
      const result = await this.bridge.list(s.id);
      if (this.entries.get(path) !== s || s.version !== version) return;
      s.history = result;
      s.historyError = undefined;
    } catch (error) {
      if (this.entries.get(path) === s && s.version === version)
        s.historyError = String(error);
    } finally {
      s.historyLoading = false;
      if (this.entries.get(path) === s) {
        this.notify(path, false);
        if (s.version !== version && !s.operation && s.alive)
          void this.refreshHistory(path);
      }
    }
  }
  async changeSession(path: string, reference: string | null, stop: boolean) {
    const s = this.entries.get(path);
    if (
      !s?.alive ||
      !this.bridge.change ||
      s.operation ||
      s.status === "stopping" ||
      (reference &&
        reference === s.history?.currentReference &&
        s.status === "ready")
    )
      return;
    const previousStatus = s.status;
    const previousError = s.error;
    s.operation = reference ?? "new";
    s.version++;
    // 已经展示的确认仍然可操作；不能在切换时自动批准或隐藏。
    for (const pending of s.pending.values()) clearTimeout(pending.timer);
    s.pending.clear();
    s.steering = undefined;
    s.steerDraft = undefined;
    s.imageSaving = undefined;
    s.steerError = undefined;
    s.modelsLoading = false;
    s.modelSwitching = false;
    s.modelRevision++;
    s.status = "loading";
    s.error = undefined;
    this.notify(path);
    try {
      const result = await this.bridge.change(s.id, reference, stop);
      if (this.entries.get(path) !== s || this.get(path)?.status === "stopping")
        return;
      s.epoch = result.epoch ?? s.epoch;
      s.model = parseModel(result.state.model);
      if (result.cancelled) {
        s.status = result.error ? "error" : previousStatus;
        s.error = result.error || previousError;
        if (result.messages !== null) s.items = historyItems(result.messages);
        s.busy =
          result.state.isStreaming === true ||
          result.state.isCompacting === true;
        s.notice = "Pi 扩展取消了会话操作";
      } else {
        this.applyIdentity(s, result.state);
        s.items = historyItems(result.messages);
        s.activeMessage = undefined;
        s.pendingUser = undefined;
        s.busy =
          result.state.isStreaming === true ||
          result.state.isCompacting === true;
        s.status = result.messages === null ? "error" : "ready";
        s.error =
          result.messages === null
            ? result.error || "当前会话消息恢复失败"
            : undefined;
        s.notice = result.error;
        s.stateLoaded = true;
        s.historyLoaded = result.messages !== null;
      }
    } catch (error) {
      if (this.entries.get(path) === s) this.fail(path, s, error);
    } finally {
      s.operation = undefined;
      if (this.entries.get(path) === s) {
        this.notify(path);
        void this.refreshHistory(path);
        if (s.alive && s.status === "ready") {
          void this.request(path, s, { type: "get_state" });
          void this.refreshModels(path);
        }
      }
    }
  }
  private modelFailure(
    path: string,
    s: ChatSession,
    type: string,
    error: string,
  ) {
    if (type === "set_model") s.modelSwitching = false;
    else s.modelsLoading = false;
    s.modelError = error;
    this.notify(path, false);
  }
  async refreshModels(path: string) {
    const s = this.entries.get(path);
    if (
      !s?.alive ||
      s.operation ||
      s.modelsLoading ||
      s.modelSwitching ||
      s.status === "stopping"
    )
      return;
    s.modelsLoading = true;
    s.modelError = undefined;
    this.notify(path, false);
    await this.request(path, s, { type: "get_available_models" });
  }
  async setModel(path: string, model: PiModel) {
    const s = this.entries.get(path);
    if (
      !s?.alive ||
      s.status !== "ready" ||
      s.busy ||
      s.operation ||
      s.requests.length ||
      s.modelSwitching ||
      s.modelsLoading
    )
      return;
    if (
      !s.models.some((m) => m.provider === model.provider && m.id === model.id)
    )
      return;
    if (s.model?.provider === model.provider && s.model.id === model.id) return;
    s.modelSwitching = true;
    s.modelError = undefined;
    s.modelRevision++;
    this.notify(path, false);
    await this.request(path, s, {
      type: "set_model",
      provider: model.provider,
      modelId: model.id,
    });
  }
  setDraft(path: string, value: string) {
    const s = this.entries.get(path);
    if (s) {
      s.draft = value;
      this.notify(path, false);
    }
  }
  pasteImages(path: string, files: File[]) {
    const s = this.entries.get(path);
    if (!s) return;
    const images = [...s.images];
    s.imageError = undefined;
    for (const file of files) {
      if (images.length === MAX_CHAT_IMAGES) {
        s.imageError = `每条消息最多粘贴 ${MAX_CHAT_IMAGES} 张图片`;
        break;
      }
      if (
        !CHAT_IMAGE_TYPES.has(file.type) ||
        !file.size ||
        file.size > MAX_CHAT_IMAGE_BYTES
      ) {
        s.imageError = "请粘贴 16 MiB 以内的 PNG、JPEG、GIF、WebP 或 BMP 图片";
        continue;
      }
      images.push({ id: crypto.randomUUID(), file });
    }
    if (images.length !== s.images.length) s.images = images;
    this.notify(path, false);
  }
  removeImage(path: string, id: string) {
    const s = this.entries.get(path);
    if (!s) return;
    s.images = s.images.filter((image) => image.id !== id);
    s.imageError = undefined;
    this.notify(path, false);
  }
  private canPrompt(s: ChatSession | undefined): s is ChatSession {
    return (
      !!s?.alive &&
      s.status === "ready" &&
      !s.operation &&
      s.steering === undefined &&
      !s.modelSwitching &&
      !s.requests.length
    );
  }
  async submitDraft(path: string) {
    const s = this.entries.get(path);
    if (!this.canPrompt(s) || s.imageSaving) return;
    const { draft, images, sessionKey } = s;
    if (!images.length) return this.prompt(path, draft);
    const saving = Symbol();
    const current = () =>
      this.entries.get(path) === s &&
      s.imageSaving === saving &&
      s.sessionKey === sessionKey;
    s.imageSaving = saving;
    s.imageError = undefined;
    this.notify(path, false);
    const paths: string[] = [];
    try {
      for (const image of images) {
        image.savedPath ??= await this.bridge.saveImage?.(image.file);
        if (!image.savedPath) throw new Error("无法保存到本地");
        if (!current() || s.images !== images || s.draft !== draft) return;
        paths.push(image.savedPath);
      }
    } catch (error) {
      if (current()) s.imageError = `图片保存失败：${String(error)}`;
      return;
    } finally {
      if (s.imageSaving === saving) {
        s.imageSaving = undefined;
        this.notify(path, false);
      }
    }
    const message = [draft.trim() ? draft : "", paths.join("\n")]
      .filter(Boolean)
      .join("\n\n");
    await this.prompt(path, message, { draft, images });
  }
  async prompt(path: string, message: string, snapshot?: ChatDraft) {
    const s = this.entries.get(path);
    if (!this.canPrompt(s) || s.imageSaving || !message.trim()) return;
    s.steerError = undefined;
    if (s.busy) {
      s.steering = message;
      s.steerDraft = snapshot;
      this.notify(path, false);
      await this.request(path, s, { type: "steer", message });
      return;
    }
    const id = crypto.randomUUID();
    s.items = [
      ...s.items,
      {
        id,
        role: "user",
        text: message,
        delivery: "sending",
        copyReady: false,
      },
    ];
    s.pendingUser = id;
    s.draft = "";
    if (snapshot) s.images = [];
    s.busy = true;
    s.version++;
    s.error = undefined;
    this.notify(path);
    await this.request(path, s, { type: "prompt", message }, id);
  }
  async abort(path: string) {
    const s = this.entries.get(path);
    if (!s?.alive) return;
    for (const request of [...s.requests])
      await this.respond(path, request.id, { cancelled: true });
    await this.request(path, s, { type: "abort" });
    await this.request(path, s, { type: "get_state" });
  }
  async respond(
    path: string,
    id: string,
    response: { value?: string; confirmed?: boolean; cancelled?: boolean },
  ) {
    const s = this.entries.get(path);
    if (!s?.alive || !s.requests.some((request) => request.id === id)) return;
    try {
      await this.bridge.send(s.id, {
        type: "extension_ui_response",
        id,
        ...response,
      });
      if (this.entries.get(path) !== s) return;
      s.requests = s.requests.filter((request) => request.id !== id);
      clearTimeout(s.expiry.get(id));
      s.expiry.delete(id);
      this.notify(path);
    } catch (error) {
      this.fail(path, s, error);
    }
  }
  private clearPending(s: ChatSession) {
    for (const pending of s.pending.values()) clearTimeout(pending.timer);
    for (const timer of s.expiry.values()) clearTimeout(timer);
    s.pending.clear();
    s.steering = undefined;
    s.steerDraft = undefined;
    s.imageSaving = undefined;
    s.steerError = undefined;
    s.modelsLoading = false;
    s.modelSwitching = false;
    s.expiry.clear();
    s.requests = [];
  }
  async close(path: string) {
    const s = this.entries.get(path);
    if (!s) return;
    s.status = "stopping";
    this.notify(path);
    try {
      const starting = this.starting.get(s.id);
      if (starting) await starting.catch(() => {});
      await this.bridge.stop(s.id);
      this.clearPending(s);
      clearTimeout(this.frames.get(path));
      this.frames.delete(path);
      if (this.entries.get(path) === s) this.entries.delete(path);
      this.notify(path);
    } catch (error) {
      this.fail(path, s, error);
      throw error;
    }
  }
  async restart(path: string) {
    const previous = this.entries.get(path);
    await this.close(path);
    await this.open(path);
    const s = this.entries.get(path);
    if (previous && s) {
      s.draft = previous.draft;
      s.images = previous.images;
      this.notify(path, false);
    }
  }
}
