import { useEffect, useReducer, useRef, useState } from "react";
import { MessageSquare } from "lucide-react";
import { ChatComposer } from "./composer";
import { Button } from "../ui/button";
import type { ChatBridge } from "../../lib/chat";
import {
  CHAT_IMAGE_TYPES,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_IMAGES,
} from "../../lib/chat-images";
import { useProjectGit } from "../../lib/use-project-git";
import {
  attachDraft,
  discardDraft,
  inspectDraft,
  loadDraft,
  removeDraftImage,
  saveDraft,
  sendDraft,
  type LocalDraft,
} from "../../lib/local-drafts";

const encoder = new TextEncoder();
// 仅保留尚未落盘的最新输入，写入成功即释放；切换项目不会丢掉正在保存的内容。
const unsaved = new Map<string, string>();
const writes = new Map<string, Promise<void>>();

export function DraftPane({
  id,
  path,
  projectName,
  bridge,
  disabled,
  onChanged,
  onConfirmed,
  onDiscard,
  onCloseProject,
}: {
  id: string;
  path: string;
  projectName: string;
  bridge: ChatBridge;
  disabled: boolean;
  onChanged: () => void;
  onConfirmed: (reference: string) => void;
  onDiscard: () => void;
  onCloseProject: () => void;
}) {
  const [draft, setDraft] = useState<LocalDraft>();
  const [loadAttempt, retryLoad] = useReducer((attempt) => attempt + 1, 0);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef("");
  const row = useRef<LocalDraft | undefined>(undefined);
  const writing = useRef<Promise<void> | undefined>(undefined);
  const operation = useRef(false);
  const checking = useRef(false);
  const mounted = useRef(false);
  const callbacks = useRef({ onChanged, onConfirmed, onDiscard });
  callbacks.current = { onChanged, onConfirmed, onDiscard };
  const git = useProjectGit(path, true, 0);
  const apply = (next: LocalDraft) => {
    row.current = next;
    if (mounted.current) setDraft(next);
  };
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    setError("");
    void Promise.resolve(writes.get(id))
      .catch(() => {})
      .then(() => loadDraft(path, id))
      .then((loaded) => {
        if (cancelled) return;
        if (
          !(["editing", "pending", "saved"] as const).includes(loaded.status)
        ) {
          throw new Error("未收到有效的草稿状态，请重试加载。");
        }
        apply(loaded);
        latest.current = unsaved.get(id) ?? loaded.text;
        setText(latest.current);
      })
      .catch((reason) => {
        if (!cancelled) setError(String(reason));
      });
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, [id, path, loadAttempt]);

  const flush = () => {
    if (writing.current) return writing.current;
    const pending = (async () => {
      while (row.current && row.current.text !== latest.current) {
        const next = await saveDraft(
          path,
          id,
          row.current.version,
          latest.current,
        );
        apply(next);
        callbacks.current.onChanged();
      }
      unsaved.delete(id);
    })();
    writing.current = pending;
    writes.set(id, pending);
    void pending
      .finally(() => {
        if (writing.current === pending) writing.current = undefined;
        if (writes.get(id) === pending) writes.delete(id);
      })
      .catch(() => {});
    return pending;
  };
  const edit = (value: string) => {
    if (operation.current || row.current?.status !== "editing") return;
    if (value.length > 64 * 1024 || encoder.encode(value).length > 64 * 1024) {
      setError("草稿最多 64 KiB，已保留原输入。");
      return;
    }
    if (!unsaved.has(id) && unsaved.size >= 16) {
      setError("未保存的输入已达上限，请先处理其他草稿。");
      return;
    }
    setError("");
    setText(value);
    latest.current = value;
    unsaved.set(id, value);
    void flush().catch((reason) => {
      if (mounted.current) setError(String(reason));
    });
  };
  const perform = async (task: () => Promise<void>) => {
    if (operation.current || disabled || !row.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (reason) {
      if (mounted.current) setError(String(reason));
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const send = () =>
    void perform(async () => {
      await flush();
      const current = row.current!;
      if (current.status !== "editing") return;
      // 即使 IPC 回执丢失，也先重新读取原生状态，不能把失败直接当作未送达。
      try {
        await sendDraft(path, id, current.version);
      } finally {
        const next = await loadDraft(path, id);
        apply(next);
        callbacks.current.onChanged();
      }
    });
  const paste = (files: File[]) =>
    void perform(async () => {
      await flush();
      const stage = bridge.stageImage;
      if (!stage) throw new Error("剪贴板附件不可用");
      for (const file of files) {
        const current = row.current!;
        if (
          current.images.length >= MAX_CHAT_IMAGES ||
          !CHAT_IMAGE_TYPES.has(file.type) ||
          !file.size ||
          file.size > MAX_CHAT_IMAGE_BYTES
        )
          throw new Error(
            "每条消息最多 8 张，每张不超过 16 MiB，请使用受支持的图片格式。",
          );
        const handle = await stage(file);
        try {
          apply(
            await attachDraft(path, id, current.version, {
              id: handle,
              name: file.name,
              size: file.size,
            }),
          );
          callbacks.current.onChanged();
        } catch (reason) {
          await bridge.releaseImage?.(handle).catch(() => {});
          throw reason;
        }
      }
    });
  const check = async () => {
    if (checking.current) return;
    checking.current = true;
    try {
      const reference = await inspectDraft(path, id);
      const next = await loadDraft(path, id);
      if (!mounted.current) return;
      const previous = row.current?.status;
      apply(next);
      if (reference && next.status === "saved") {
        if (!next.text && !next.images.length)
          await discardDraft(path, id, next.version);
        if (mounted.current) callbacks.current.onConfirmed(reference);
      } else if (next.status === "editing") {
        if (previous === "pending")
          setError("Pi 未能提交首条消息，草稿已保留，可重新发送。");
        callbacks.current.onChanged();
      }
    } finally {
      checking.current = false;
    }
  };
  useEffect(() => {
    if (draft?.status !== "pending" && draft?.status !== "saved") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      void check()
        .catch((reason) => {
          if (!cancelled && mounted.current) setError(String(reason));
        })
        .finally(() => {
          if (!cancelled) timer = setTimeout(next, 1000);
        });
    };
    timer = setTimeout(next, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft?.status, id, path]);

  const pending = draft?.status === "pending" || draft?.status === "saved";
  const editable = draft?.status === "editing" && !busy;
  return (
    <section
      aria-label="新建会话草稿"
      aria-hidden="false"
      className="chat-workspace absolute inset-0 flex min-w-0 flex-col"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 px-5 text-xs text-muted-foreground">
        <MessageSquare size={14} />
        <span>新建会话 · 草稿</span>
        <Button
          className="ml-auto"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={onCloseProject}
        >
          关闭项目
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!draft || busy || pending}
          onClick={() =>
            void perform(async () => {
              await writing.current?.catch(() => {});
              await discardDraft(path, id, row.current!.version);
              unsaved.delete(id);
              if (mounted.current) callbacks.current.onDiscard();
            })
          }
        >
          放弃草稿
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
        <div>
          <p className="text-xl font-medium">要在{projectName}中构建什么？</p>
          <p className="mt-2 text-sm text-muted-foreground">
            {!draft
              ? error
                ? "草稿尚未加载。"
                : "正在加载草稿…"
              : pending
                ? "首次提交待核对，不会自动重发。"
                : "首次发送时才启动 Pi。"}
          </p>
          {pending && (
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={busy}
              onClick={() => void perform(check)}
            >
              检查保存状态
            </Button>
          )}
        </div>
      </div>
      <div className="chat-composer-dock shrink-0 px-4 pb-3 pt-2 sm:px-6">
        <div className="mx-auto w-full max-w-[72rem]">
          {error && (
            <div role="alert" className="mb-2 text-sm text-error">
              {error}
              {!draft && (
                <Button variant="ghost" size="sm" onClick={retryLoad}>
                  重试加载
                </Button>
              )}
              {draft?.status === "editing" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void perform(flush)}
                >
                  重试保存
                </Button>
              )}
            </div>
          )}
          <ChatComposer
            path={path}
            active
            git={git}
            draft={text}
            draftAttachmentId={id}
            images={draft?.images}
            onDraft={edit}
            onSend={send}
            ready={editable && !disabled}
            inputReadOnly={!editable}
            busy={false}
            alive={false}
            onStop={() => {}}
            onPasteImages={paste}
            onRemoveImage={(image) =>
              void perform(async () => {
                await flush();
                apply(
                  await removeDraftImage(path, id, row.current!.version, image),
                );
                callbacks.current.onChanged();
              })
            }
          />
        </div>
      </div>
    </section>
  );
}
