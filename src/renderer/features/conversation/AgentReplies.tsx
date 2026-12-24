import { Check, CheckCircle2, Copy, Network, Reply } from 'lucide-react';
import { createContext, useContext, useEffect, useState } from 'react';
import { Markdown } from '../../../../plugins/markdown/web';
import type { AgentSender } from '../../../../plugins/subagents/contract';
import { OpenAgent, status } from '../../../../plugins/subagents/web';
import { useExpansion } from '../../../../plugins/tools/expansion';
import { SaveAnswer } from '../library/Library';
import { reportPreview } from './AgentTasks';

export const AgentReplies = createContext<{
  reported: Set<number>;
  cite: (text: string) => void;
} | null>(null);

export function AgentMessage({
  id,
  sender,
  text,
}: {
  id: string;
  sender: AgentSender;
  text: string;
}) {
  const open = useContext(OpenAgent);
  const [expanded, toggle] = useExpansion(`agent-message:${id}`, false);
  const long =
    !!sender.outcome && (text.length > 180 || text.split('\n', 5).length > 4);
  return (
    <article className="agent-message" data-message-id={id}>
      <button
        className="agent-action"
        type="button"
        disabled={!open}
        onClick={() => open?.(sender.id)}
      >
        <Network size={14} aria-hidden="true" />
        {sender.id === 1 ? '主对话分派' : sender.name}
        {sender.outcome &&
          sender.outcome !== 'answered' &&
          ` · ${status[sender.outcome]}`}
      </button>
      {long && !expanded ? (
        <p className="agent-message-preview">{reportPreview(text)}</p>
      ) : (
        <Markdown text={text} />
      )}
      {long && (
        <button
          type="button"
          className="agent-action"
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {expanded ? '收起报告' : '查看完整报告'}
        </button>
      )}
    </article>
  );
}

export function AnswerActions({ id, text }: { id: string; text: string }) {
  const actions = useContext(AgentReplies);
  if (!actions) return <SaveAnswer body={text} id={id} />;
  if (!text.trim()) return null;
  // 仅标记主对话中确有回执的那次回答，不能从成员空闲或正文相同推断已经回报。
  const sent = actions.reported.has(Number(id.split(':', 1)[0]));
  return (
    <div className="agent-reply-actions">
      {sent ? (
        <span className="agent-delivered">
          <CheckCircle2 size={15} aria-hidden="true" />
          已回报主对话
        </span>
      ) : (
        <button
          type="button"
          className="agent-cite"
          onClick={() => actions.cite(text)}
        >
          <Reply size={16} aria-hidden="true" />
          引用到主对话
        </button>
      )}
      <CopyReply text={text} />
    </div>
  );
}

function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const Icon = copied === '已复制' ? Check : Copy;
  return (
    <button
      type="button"
      className="agent-copy"
      aria-label={copied || '复制子代理回复'}
      title="复制子代理回复"
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied('已复制');
        } catch {
          setCopied('复制失败');
        }
      }}
    >
      <Icon size={15} aria-hidden="true" />
      {copied}
    </button>
  );
}
