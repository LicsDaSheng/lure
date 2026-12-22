import { X } from 'lucide-react';
import {
  type ClipboardEvent,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  type ChatImage,
  type ImageRef,
  imageType,
  maxImageBytes,
  maxImages,
} from '../../../shared/chat';
import type { Attachment, ChatStore } from './store';
import './chat-images.css';

export const LoadImage = createContext<
  ((ref: ImageRef) => Promise<ChatImage>) | undefined
>(undefined);

export function pasteImages(
  event: ClipboardEvent,
  chat: ChatStore,
  projectId: string,
) {
  const data = event.clipboardData;
  const files = data.files?.length
    ? Array.from(data.files)
    : Array.from(data.items ?? []).flatMap((item) => {
        const file = item.kind === 'file' && item.getAsFile();
        return file ? [file] : [];
      });
  const images = files.filter((file) => file.type.startsWith('image/'));
  if (!images.length) return;
  event.preventDefault();
  addAttachments(chat, projectId, images);
}

// 混选时图片校验和包含路径的草稿一起提交，避免只添加部分文件。
export function addAttachments(
  chat: ChatStore,
  projectId: string,
  images: File[],
  draft?: string,
) {
  const attachments =
    chat.store.getState().threads[projectId]?.attachments ?? [];
  const error = (attachmentError: string) => {
    chat.patch(projectId, { attachmentError });
    return false;
  };
  if (attachments.length + images.length > maxImages)
    return error(`每条消息最多添加 ${maxImages} 张图片。`);
  if (images.some((file) => !imageType.safeParse(file.type).success))
    return error('仅支持 PNG、JPEG、GIF 和 WebP 图片。');
  if (images.some((file) => file.size > maxImageBytes))
    return error('每张图片不能超过 20 MB。');
  chat.patch(projectId, {
    attachmentError: undefined,
    ...(draft !== undefined && { draft }),
    attachments: [
      ...attachments,
      ...images.map((file) => ({ id: crypto.randomUUID(), file })),
    ],
  });
  return true;
}

const Picture = memo(function Picture({
  image,
  number,
  invalid,
}: {
  image: ChatImage;
  number: number;
  invalid?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const src = `data:${image.mimeType};base64,${image.data}`;
  const label = `图片 ${number}`;
  return (
    <>
      <button
        className="picture-open"
        type="button"
        aria-label={`预览${label}`}
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <img src={src} alt={label} onError={invalid} />
      </button>
      <dialog
        ref={dialog}
        className="picture-dialog"
        aria-label={label}
        onClose={() => setOpen(false)}
      >
        {open && <img src={src} alt={label} />}
        <button
          type="button"
          aria-label="关闭预览"
          onClick={() => dialog.current?.close()}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </dialog>
    </>
  );
});

// Keep Files in the session draft until read. Leaving the draft aborts unfinished
// reads; returning to it restarts only those, in the original paste order.
const DraftPicture = memo(function DraftPicture({
  attachment,
  number,
  chat,
  projectId,
}: {
  attachment: Attachment;
  number: number;
  chat: ChatStore;
  projectId: string;
}) {
  const { id, file, image } = attachment;
  const replace = useCallback(
    (next?: Attachment) => {
      const current = chat.store.getState().threads[projectId]?.attachments;
      if (!current?.includes(attachment)) return;
      chat.patch(projectId, {
        attachments: current.flatMap((item) =>
          item !== attachment ? [item] : next ? [next] : [],
        ),
        ...(!next && { attachmentError: undefined }),
      });
    },
    [chat, projectId, attachment],
  );
  useEffect(() => {
    if (!file) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      const data =
        typeof reader.result === 'string' && reader.result.split(',')[1];
      replace(
        data
          ? { id, image: { mimeType: imageType.parse(file.type), data } }
          : { id },
      );
    };
    reader.readAsDataURL(file);
    return () => {
      reader.onloadend = null;
      reader.abort();
    };
  }, [file, id, replace]);
  return (
    <div className="picture-draft">
      {image ? (
        <Picture
          image={image}
          number={number}
          invalid={() => replace({ id })}
        />
      ) : file ? (
        <span role="status">读取中…</span>
      ) : (
        <span role="alert">图片无效</span>
      )}
      <button
        className="picture-remove"
        type="button"
        aria-label={`移除图片 ${number}`}
        onClick={() => replace()}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
});

export function DraftImages({
  items,
  chat,
  projectId,
}: {
  items: Attachment[];
  chat: ChatStore;
  projectId: string;
}) {
  if (!items.length) return null;
  return (
    <div className="picture-strip">
      {items.map((item, i) => (
        <DraftPicture
          key={item.id}
          attachment={item}
          number={i + 1}
          chat={chat}
          projectId={projectId}
        />
      ))}
    </div>
  );
}

function StoredPicture({ kind, id, index }: ImageRef) {
  const load = useContext(LoadImage);
  const area = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<ChatImage>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = area.current;
    if (!load || !element || failed) return;
    let current = true;
    const read = () => {
      if (!current) return;
      void load({ kind, id, index }).then(
        (picture) => {
          if (current) setImage(picture);
        },
        () => {
          if (current) setFailed(true);
        },
      );
    };
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === 'undefined' || kind !== 'entry') read();
    else {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer?.disconnect();
            read();
          }
        },
        { rootMargin: '200px' },
      );
      observer.observe(element);
    }
    return () => {
      current = false;
      observer?.disconnect();
    };
  }, [kind, id, index, load, failed]);
  return (
    <div className="picture-cell" ref={area}>
      {failed ? (
        <button type="button" onClick={() => setFailed(false)}>
          图片加载失败，重试
        </button>
      ) : image ? (
        <Picture image={image} number={index + 1} />
      ) : (
        <span>加载图片…</span>
      )}
    </div>
  );
}

export function MessageImages({
  id,
  count,
  queued,
}: {
  id: string;
  count: number;
  queued?: boolean;
}) {
  const kind = queued ? 'queued' : id.startsWith('user:') ? 'active' : 'entry';
  const refId = kind === 'active' ? id.slice(5) : id;
  return (
    <div className="picture-grid">
      {Array.from({ length: count }, (_, index) => (
        <StoredPicture
          // biome-ignore lint/suspicious/noArrayIndexKey: the index is part of an immutable Durable image reference.
          key={`${kind}:${id}:${index}`}
          kind={kind}
          id={refId}
          index={index}
        />
      ))}
    </div>
  );
}
