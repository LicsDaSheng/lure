import { ArrowLeft, Ellipsis, ShieldCheck } from 'lucide-react';
import { useId, useRef } from 'react';
import type { AgentInfo } from '../../../../plugins/subagents/contract';
import { AgentPicker, status } from '../../../../plugins/subagents/web';

function permissions(tools: string[]) {
  const names = tools.filter((name) => name !== 'subagent');
  if (!names.length) return '仅通信';
  if (names.every((name) => name === 'read')) return '只读';
  const access = [];
  if (names.includes('edit') || names.includes('write'))
    access.push('可改文件');
  if (names.includes('bash')) access.push('可执行命令');
  return access.join(' · ') || `${names.length} 项工具`;
}

export function AgentHeader({
  agent,
  agents,
  busy,
  disabled,
  open,
  control,
}: {
  agent: AgentInfo;
  agents: AgentInfo[];
  busy: boolean;
  disabled: boolean;
  open: (id: number) => void;
  control: (action: 'stop' | 'archive' | 'restore') => void;
}) {
  const detailsId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const scope = `${agent.workspaceId ? '独立工作区' : '共享工作区'} · ${permissions(agent.tools)}`;
  return (
    <header className="agent-header">
      <button
        type="button"
        className="agent-action"
        aria-label="返回主对话"
        title="返回主对话 (Esc)"
        onClick={() => open(1)}
      >
        <ArrowLeft size={16} aria-hidden="true" />
        主对话
      </button>
      <span className="agent-slash" aria-hidden="true">
        /
      </span>
      <AgentPicker agents={agents} current={agent} open={open} />
      <span className="agent-scope" title={scope}>
        <ShieldCheck size={14} aria-hidden="true" />
        {scope}
      </span>
      {agent.archived ? (
        <button
          type="button"
          className="agent-action"
          disabled={disabled}
          title="已归档，取消归档不会重新执行任务"
          onClick={() => control('restore')}
        >
          取消归档
        </button>
      ) : busy ? (
        <button
          type="button"
          className="agent-stop-one"
          disabled={disabled}
          onClick={() => control('stop')}
        >
          停止子代理
        </button>
      ) : (
        agent.state !== 'idle' && (
          <span className="agent-result" data-state={agent.state}>
            {status[agent.state]}
          </span>
        )
      )}
      <button
        type="button"
        className="agent-more"
        popoverTarget={detailsId}
        aria-haspopup="dialog"
        aria-label="子代理详情与管理"
        title="子代理详情与管理"
      >
        <Ellipsis size={19} aria-hidden="true" />
      </button>
      <div
        id={detailsId}
        ref={panel}
        className="agent-details"
        role="dialog"
        aria-label="子代理详情"
        popover="auto"
      >
        <strong>
          {agent.name} · {agent.archived ? '已归档' : status[agent.state]}
        </strong>
        <p>{scope}</p>
        <p>
          {agent.forked ? '继承主对话历史' : '独立上下文'} · {agent.modelId}
        </p>
        <p>
          {agent.tokens.toLocaleString()} tokens
          {agent.cost > 0 ? ` · $${agent.cost.toFixed(4)}` : ''}
        </p>
        <p>工具：{agent.tools.join('、') || '无'}</p>
        {!agent.archived && (
          <button
            type="button"
            className="model-button"
            disabled={disabled}
            onClick={() => {
              panel.current?.hidePopover?.();
              control('archive');
            }}
          >
            {busy ? '停止并归档' : '归档子代理'}
          </button>
        )}
      </div>
    </header>
  );
}
