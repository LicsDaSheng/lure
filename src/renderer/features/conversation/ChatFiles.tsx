import { Plus } from 'lucide-react';
import { type RefObject, useRef, useState } from 'react';
import { imageType } from '../../../shared/chat';
import type { FileScope } from '../../../shared/files';
import {
  insertFileReferences,
  localReference,
} from '../environment/file-reference';
import { addAttachments } from './ChatImages';
import { RemoteFilePicker } from './RemoteFilePicker';
import type { ChatStore } from './store';
import './chat-files.css';

export function ChatFiles({
  chat,
  input,
  scope,
  root,
  remote,
}: {
  chat: ChatStore;
  input: RefObject<HTMLTextAreaElement | null>;
  scope?: FileScope;
  root?: string;
  remote?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const title = !scope
    ? '工作区就绪后可添加文件'
    : remote
      ? `引用 ${remote} 上的文件（仅发送路径）`
      : '添加文件（普通文件仅发送路径，PNG、JPEG、GIF、WebP 发送图片内容）';

  function add(paths: string[], images: File[] = []) {
    const field = input.current;
    if (!field || !scope) return;
    const { projectId } = scope;
    const next = paths.length
      ? insertFileReferences(
          field.value,
          paths,
          field.selectionStart,
          field.selectionEnd,
        )
      : undefined;
    if (next && next.draft.length > field.maxLength) {
      chat.patch(projectId, {
        attachmentError: '添加路径后消息过长，请减少文件或缩短消息。',
      });
      return;
    }
    if (!addAttachments(chat, projectId, images, next?.draft)) return;
    requestAnimationFrame(() => {
      if (!field.isConnected || (next && field.value !== next.draft)) return;
      field.focus();
      if (next) field.setSelectionRange(next.caret, next.caret);
    });
  }

  function pick(files: File[]) {
    if (!scope || remote || !files.length) return;
    const images: File[] = [];
    const paths: string[] = [];
    try {
      for (const file of files) {
        if (imageType.safeParse(file.type).success) images.push(file);
        else {
          const path = window.lure.files.pathForFile(file);
          if (!path) throw Error('没有系统路径');
          paths.push(localReference(path, root));
        }
      }
    } catch {
      chat.patch(scope.projectId, {
        attachmentError: '无法获取文件路径，请重新选择本机文件。',
      });
      return;
    }
    add(paths, images);
  }

  return (
    <>
      <button
        type="button"
        className="chat-attach"
        aria-label="添加文件"
        aria-haspopup="dialog"
        title={title}
        disabled={!scope}
        onClick={() => {
          input.current?.focus();
          if (remote) setOpen(true);
          else picker.current?.click();
        }}
      >
        <Plus size={18} aria-hidden="true" />
      </button>
      {!remote && (
        <input
          ref={picker}
          type="file"
          aria-label="选择本机文件"
          hidden
          multiple
          disabled={!scope}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            pick(files);
          }}
        />
      )}
      {open && remote && scope && (
        <RemoteFilePicker
          machine={remote}
          scope={scope}
          close={() => setOpen(false)}
          insert={add}
        />
      )}
    </>
  );
}
