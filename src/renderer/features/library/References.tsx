import { BookOpen, FileText, Plus, Sparkles, X } from 'lucide-react';
import { createContext, useContext, useId, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  attachmentText,
  type Material,
  referenceBudget,
} from '../../../shared/library';
import type { ChatStore } from '../conversation/store';
import {
  type PickerStart,
  ReferencePicker,
  useRecommendations,
} from './ReferencePicker';
import './references.css';

export const LibraryContext = createContext<{
  tracing?: boolean;
  visible?: boolean;
  open: (kind: Material['kind']) => void;
  save?: (body: string, messageId: string, global?: boolean) => void;
} | null>(null);

type Props = { chat: ChatStore; projectId: string; model?: string };
export function ReferenceChips(props: Props) {
  const library = useContext(LibraryContext);
  if (!library || library.visible) return null;
  return <ReferenceBar {...props} manage={library.open} />;
}

const prompts = [
  ['总结要点', '请总结引用资料中的关键要点，并列出需要注意的事项。'],
  ['给出方案', '请结合引用资料和当前项目，给出具体的实施步骤和验证方法。'],
] as const;

function ReferenceBar({
  chat,
  projectId,
  model,
  manage,
}: Props & { manage: (kind: Material['kind']) => void }) {
  const refs =
    useStore(chat.store, (s) => s.threads[projectId]?.references) ?? [];
  const draft = useStore(chat.store, (s) => s.threads[projectId]?.draft) ?? '';
  const matches = useRecommendations(projectId, draft, refs);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState<PickerStart>('note');
  const [open, setOpen] = useState(false);
  const close = () => panel.current?.hidePopover();
  const trigger = (value: PickerStart) =>
    ({
      type: 'button',
      popoverTarget: id,
      popoverTargetAction: start === value ? 'toggle' : 'show',
      'aria-haspopup': 'dialog',
      onClick: () => setStart(value),
    }) as const;
  return (
    <div className="reference-chips">
      <div className="reference-actions">
        <button
          className="library-link"
          title="从项目笔记或全局知识中选择资料"
          {...trigger('note')}
        >
          <Plus size={15} aria-hidden="true" />
          引用资料
        </button>
        {!!matches?.length && (
          <button
            className="library-link reference-match"
            title="仅在本机匹配当前消息，确认引用后才会随消息发送"
            {...trigger('recommend')}
          >
            <Sparkles size={14} aria-hidden="true" />
            查看 {matches.length} 条相关知识
          </button>
        )}
        {!!refs.length && (
          <span role="status" title={`随本条消息发送给 ${model ?? '所选模型'}`}>
            已引用 {refs.length} 条 ·{' '}
            <span className="reference-budget">
              {attachmentText(refs).length}/{referenceBudget} 字 ·{' '}
            </span>
            随本条消息发送给 {model ?? '所选模型'}
          </span>
        )}
      </div>
      {!!refs.length && (
        <div className="reference-list">
          {refs.map((ref) => {
            const note = ref.kind === 'note';
            const Icon = note ? FileText : BookOpen;
            return (
              <div className="reference-chip" key={ref.id}>
                <button
                  {...trigger(ref)}
                  title={`查看${note ? '项目笔记' : '全局知识'}：${ref.title}`}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{ref.title}</span>v{ref.version}
                  {ref.body.length < ref.length && ' · 选段'}
                </button>
                <button
                  type="button"
                  aria-label={`移除引用：${ref.title}`}
                  title="移除引用"
                  onClick={() =>
                    chat.compose(projectId, {
                      references: refs.filter((item) => item !== ref),
                    })
                  }
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            );
          })}
          {!draft && (
            <div className="reference-prompts">
              快捷提问
              {prompts.map(([label, text]) => (
                <button
                  key={label}
                  type="button"
                  className="library-link"
                  title={`${text}（填入输入框，不会发送）`}
                  onClick={() => chat.compose(projectId, { draft: text })}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div
        id={id}
        ref={panel}
        className="reference-picker"
        popover="auto"
        role="dialog"
        aria-label="引用资料"
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        {open && (
          <ReferencePicker
            key={typeof start === 'string' ? start : start.id}
            start={start}
            chat={chat}
            projectId={projectId}
            matches={matches}
            draft={draft}
            refs={refs}
            manage={manage}
            close={close}
          />
        )}
      </div>
    </div>
  );
}
