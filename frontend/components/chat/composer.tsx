import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowUp, Folder, ImageIcon, Square, X } from "lucide-react";
import type { DraftImage } from "../../lib/chat";
import { readImageData } from "../../lib/chat-images";
import type { ProjectGit } from "../../lib/project-git";
import { useNearViewport, useThumbnail } from "./image-budget";
import { GitSummary } from "./git-summary";

function DraftThumbnail({
  file,
  name,
  handle,
  draftId,
  disabled,
  onRemove,
}: {
  file?: File;
  name?: string;
  handle: string;
  draftId?: string;
  disabled?: boolean;
  onRemove: () => void;
}) {
  const [src, setSrc] = useState("");
  const box = useRef<HTMLLIElement>(null);
  const visible = useNearViewport(box);
  const thumbnail = useThumbnail(
    "",
    file ? "" : handle,
    visible,
    true,
    draftId,
  );
  const label = name || file?.name || "剪贴板图片";
  useEffect(() => {
    if (!file) return;
    let mounted = true;
    void readImageData(file)
      .then((url) => {
        if (mounted) setSrc(url);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [file]);
  return (
    <li ref={box} className="chat-draft-image" title={label}>
      {src || thumbnail.src ? (
        <img
          src={src || thumbnail.src}
          alt={label}
          onError={() => {
            if (src) setSrc("");
            else thumbnail.onError();
          }}
        />
      ) : (
        <ImageIcon size={20} aria-label={label} />
      )}
      <button
        type="button"
        disabled={disabled}
        aria-label={`移除 ${label}`}
        title={`移除 ${label}`}
        onClick={onRemove}
      >
        <X size={14} />
      </button>
    </li>
  );
}

export function ChatComposer({
  draft,
  images = [],
  imageSaving,
  draftAttachmentId,
  inputReadOnly,
  imageError,
  onPasteImages,
  onRemoveImage,
  path,
  active,
  ready,
  busy,
  alive,
  onDraft,
  onSend,
  onStop,
  modelPicker,
  notice,
  quotaStatus,
  git,
  steerError,
}: {
  notice?: string;
  quotaStatus?: string;
  git?: ProjectGit;
  steerError?: string;
  modelPicker?: ReactNode;
  draft: string;
  images?: DraftImage[];
  imageSaving?: boolean;
  draftAttachmentId?: string;
  inputReadOnly?: boolean;
  imageError?: string;
  onPasteImages: (files: File[]) => void;
  onRemoveImage: (id: string) => void;
  path: string;
  active: boolean;
  ready: boolean;
  busy: boolean;
  alive: boolean;
  onDraft: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const canSend =
    ready && !imageSaving && (!!draft.trim() || images.length > 0);
  const sendLabel = busy ? "发送补充消息" : "发送";
  useLayoutEffect(() => {
    const node = input.current;
    if (!node || !active) return;
    node.style.height = "0px";
    node.style.height = Math.min(200, Math.max(64, node.scrollHeight)) + "px";
  }, [draft, active]);
  useLayoutEffect(() => {
    if (active) input.current?.focus();
  }, [active]);
  return (
    <div className="chat-composer-shell">
      <div
        className="chat-composer-context"
        role="group"
        aria-label="当前项目与状态"
      >
        <span
          className="chat-composer-project flex min-w-0 items-center gap-1.5"
          title={path}
        >
          <Folder size={12} className="shrink-0" />
          <span className="truncate">
            {path.split(/[\\/]/).filter(Boolean).at(-1) || path}
          </span>
        </span>
        <div className="chat-composer-git">
          <GitSummary git={git} />
        </div>
        {(quotaStatus || notice) && (
          <div
            role={quotaStatus ? undefined : "status"}
            className="chat-composer-notice min-w-0 text-right break-words"
          >
            {quotaStatus && (
              <div
                role="group"
                aria-label="订阅剩余额度与重置时间"
                title="订阅剩余额度与重置时间"
              >
                {quotaStatus}
              </div>
            )}
            {quotaStatus && notice ? <div role="status">{notice}</div> : notice}
          </div>
        )}
      </div>
      {steerError && (
        <p role="alert" className="break-words px-2 pb-2 text-xs text-error">
          {steerError}
        </p>
      )}
      {imageError && (
        <p role="alert" className="break-words px-2 pb-2 text-xs text-error">
          {imageError}
        </p>
      )}
      <form
        className="chat-composer"
        aria-label="消息输入区"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) onSend();
        }}
      >
        {!!images.length && (
          <ul className="chat-draft-images" aria-label="待发送图片">
            {images.map((image) => (
              <DraftThumbnail
                key={image.id}
                file={image.file}
                name={image.name}
                handle={image.id}
                draftId={draftAttachmentId}
                disabled={inputReadOnly}
                onRemove={() => {
                  onRemoveImage(image.id);
                  input.current?.focus();
                }}
              />
            ))}
          </ul>
        )}
        <textarea
          ref={input}
          data-chat-input
          aria-label="发送给 Pi 的消息"
          placeholder={
            busy ? "补充当前任务的要求…" : "向 Pi 提问，或描述你想完成的任务…"
          }
          className="chat-composer-input"
          rows={2}
          readOnly={inputReadOnly}
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          onPaste={(event) => {
            if (inputReadOnly) return;
            const clipboard = event.clipboardData;
            const images = Array.from(clipboard.files ?? []).filter((file) =>
              file.type.startsWith("image/"),
            );
            if (!images.length) {
              for (const item of Array.from(clipboard.items ?? [])) {
                if (item.kind !== "file" || !item.type.startsWith("image/"))
                  continue;
                const image = item.getAsFile();
                if (image) images.push(image);
              }
            }
            if (!images.length) return;
            if (!clipboard.getData("text/plain")) event.preventDefault();
            onPasteImages(images);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault();
              if (canSend) onSend();
            }
          }}
        />
        <div className="chat-composer-controls">
          {modelPicker ?? (
            <span className="chat-provider-label">
              <span className="size-1.5 rounded-full bg-current opacity-50" />
              Pi
              <span className="font-normal text-muted-foreground">
                本地运行
              </span>
            </span>
          )}
          <div className="chat-composer-actions">
            {imageSaving && (
              <span
                role="status"
                className="self-center text-xs text-muted-foreground"
              >
                正在保存图片…
              </span>
            )}
            {busy && (
              <button
                type="button"
                className="chat-submit chat-stop"
                aria-label="停止"
                title="停止生成"
                disabled={!alive}
                onClick={onStop}
              >
                <Square size={13} fill="currentColor" />
              </button>
            )}
            <button
              type="submit"
              className="chat-submit"
              aria-label={sendLabel}
              title={busy ? sendLabel : "发送消息"}
              disabled={!canSend}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
