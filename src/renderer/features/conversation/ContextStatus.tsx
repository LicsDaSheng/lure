import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type ChatSnapshot, fallbackContextWindow } from '../../../shared/chat';
import type { ConversationModel } from './conversation-model';
import './context-status.css';

const count = new Intl.NumberFormat('zh-CN');

export function ContextStatus({
  model,
  snapshot,
  windowSize,
  sameModel,
  disabled,
  compact,
}: {
  model: ConversationModel;
  snapshot: ChatSnapshot;
  windowSize?: number;
  sameModel: boolean;
  disabled: boolean;
  compact: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const live = useSyncExternalStore(
    model.context.subscribe,
    model.context.read,
  );
  const usage = live ?? snapshot.context;
  const capacity = windowSize ?? fallbackContextWindow;
  const tokens = usage?.tokens ?? 0;
  const percent = Math.round((tokens / capacity) * 100);
  const compacting =
    model.run?.action === 'compact' ? 'manual' : live?.compacting;
  const label =
    compacting === 'overflow'
      ? '超限压缩中'
      : compacting
        ? '压缩中'
        : `${percent === 0 && tokens > 0 ? '<1' : percent}%`;
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !box.current?.contains(event.target))
        setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
  return (
    <div className="context-status" ref={box}>
      <button
        type="button"
        className="context-toggle"
        ref={trigger}
        aria-expanded={open}
        title="查看上下文用量与压缩选项"
        aria-label={`上下文用量 ${label}`}
        onClick={() => setOpen(!open)}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 16 16"
          fill="none"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6" stroke="var(--border-strong)" />
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="currentColor"
            pathLength="100"
            strokeDasharray={`${Math.min(percent, 100)} 100`}
            transform="rotate(-90 8 8)"
          />
        </svg>
        {label}
      </button>
      {open && (
        <section className="context-panel" aria-label="上下文窗口">
          <h3>上下文窗口</h3>
          <div>
            估算用量{' '}
            <strong>
              {count.format(tokens)} / {count.format(capacity)} tokens
            </strong>
          </div>
          <progress
            aria-label="上下文占比"
            max={capacity}
            value={Math.min(tokens, capacity)}
          />
          {!windowSize && <p>模型未提供窗口大小，按默认值估算。</p>}
          <div>
            自动压缩已开启 <span>已压缩 {usage?.compactions ?? 0} 次</span>
          </div>
          <p>
            使用会话模型总结早期内容，保留近期消息和完整本地历史。生成摘要会消耗模型额度。
          </p>
          {!sameModel && snapshot.choice && (
            <p>如需手动压缩，请切回上次使用的模型。</p>
          )}
          <button
            type="button"
            className="model-button"
            disabled={disabled || !sameModel || !tokens}
            onClick={() => {
              setOpen(false);
              trigger.current?.focus();
              compact();
            }}
          >
            立即压缩上下文
          </button>
        </section>
      )}
    </div>
  );
}
