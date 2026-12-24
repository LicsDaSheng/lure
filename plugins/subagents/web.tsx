import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Network,
} from 'lucide-react';
import {
  createContext,
  type KeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { AgentInfo } from './contract';
import './subagents.css';

export const OpenAgent = createContext<((id: number) => void) | undefined>(
  undefined,
);
export const status = {
  idle: '已完成',
  working: '运行中',
  interrupted: '待恢复',
  failed: '失败',
  stopped: '已停止',
};

const actions = new Map(
  Object.entries({
    read: '读取文件',
    write: '写入文件',
    edit: '修改文件',
    bash: '执行命令',
    codemode: '运行脚本',
    subagent: '与其他代理协作',
    reply: '提交回复',
    notes_list: '查看笔记目录',
    notes_search: '搜索笔记',
    notes_read: '读取笔记',
    notes_create: '创建笔记',
    notes_update: '更新笔记',
    knowledge_search: '搜索全局知识',
    knowledge_read: '读取全局知识',
  }),
);

// 只描述已知阶段，不把推理、流式回复或命令当作结果展示。
export function agentActivity(agent: AgentInfo): string {
  if (agent.state !== 'working') return status[agent.state];
  const tool =
    agent.activeTools?.find((t) => t.status === 'running') ??
    agent.activeTools?.[0];
  if (tool) {
    const action = actions.get(tool.name) ?? '调用工具';
    return `${tool.status === 'pending' ? '等待' : '正在'}${action}`;
  }
  if (agent.partial) return '正在回复';
  if (agent.thought) return '正在思考';
  return status.working;
}

type Agents = {
  agents: AgentInfo[];
  open: (id: number) => void;
};

export function AgentBar({ agents, open }: Agents) {
  const id = useId();
  if (!agents.length) return null;
  const active = agents.filter((row) => !row.archived);
  const row = active.length === 1 ? active[0] : undefined;
  const counts = { working: 0, idle: 0, failed: 0, interrupted: 0, stopped: 0 };
  for (const item of active) counts[item.state]++;
  const complete = counts.idle === active.length;
  return (
    <fieldset
      className="agent-bar"
      aria-label={active.length ? '子代理列表' : undefined}
      data-compact={complete}
    >
      {!!active.length && <Network size={15} aria-hidden="true" />}
      {row && (
        <button
          type="button"
          className="agent-direct"
          aria-label={`打开子代理 ${row.name} · ${status[row.state]}`}
          title={`${row.name} · ${row.modelId} · ${row.tokens} tokens`}
          onClick={() => open(row.id)}
        >
          <strong>{row.name}</strong>
          <span data-state={row.state}>{status[row.state]}</span>
        </button>
      )}
      {active.length > 1 && (
        <div className="agent-summary" aria-live="polite">
          <span>
            <strong>{counts.working || active.length} 个子代理</strong>
            {counts.working ? '在后台运行' : complete ? '已完成' : ''}
          </span>
          {(['failed', 'interrupted', 'stopped'] as const).map(
            (state) =>
              counts[state] > 0 && (
                <span key={state} data-state={state}>
                  {counts[state]} 个{status[state]}
                </span>
              ),
          )}
        </div>
      )}
      <button
        type="button"
        className="agent-all"
        popoverTarget={id}
        aria-haspopup="dialog"
      >
        {!active.length && <Archive size={14} aria-hidden="true" />}
        {active.length ? '全部子代理' : '已归档的子代理'}
        <ChevronUp size={13} aria-hidden="true" />
      </button>
      <AgentList id={id} agents={agents} open={open} />
    </fieldset>
  );
}

export function AgentPicker({
  agents,
  current,
  open,
  recipient = false,
}: Agents & { current: AgentInfo; recipient?: boolean }) {
  const id = useId();
  const duplicate = agents.some(
    (row) => row.id !== current.id && row.name === current.name,
  );
  const name = duplicate ? `${current.name} #${current.id}` : current.name;
  return (
    <>
      <button
        type="button"
        className="agent-picker"
        data-recipient={recipient}
        aria-label={recipient ? '切换收件人' : '切换子代理'}
        aria-description={name}
        title={name}
        popoverTarget={id}
        aria-haspopup="dialog"
      >
        {recipient && <Network size={14} aria-hidden="true" />}
        <span>
          {recipient && '发给：'}
          {name}
        </span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <AgentList id={id} agents={agents} current={current.id} open={open} />
    </>
  );
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === 'Escape') {
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.hidePopover();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const step = event.key === 'ArrowDown' ? 1 : -1;
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? -1
        : (index + step) % buttons.length;
  buttons.at(next)?.focus();
}

function AgentList({
  id,
  agents,
  current,
  open,
}: Agents & { id: string; current?: number }) {
  const panel = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    if (!visible) return;
    const selected = panel.current?.querySelector<HTMLButtonElement>(
      'button[aria-current]',
    );
    (selected ?? panel.current?.querySelector('button'))?.focus();
  }, [visible]);

  // 按注册顺序分组；状态变化和流式更新不改变按钮位置。
  const active: AgentInfo[] = [];
  const archived: AgentInfo[] = [];
  const names = new Map<string, number>();
  if (visible) {
    for (const row of agents) {
      (row.archived ? archived : active).push(row);
      names.set(row.name, (names.get(row.name) ?? 0) + 1);
    }
  }
  function renderRow(row: AgentInfo) {
    const selected = current === row.id;
    const activity = agentActivity(row);
    return (
      <button
        key={row.id}
        type="button"
        aria-current={selected || undefined}
        title={`${row.name} · ${row.modelId} · ${row.tokens} tokens`}
        onClick={() => {
          panel.current?.hidePopover();
          if (!selected) open(row.id);
        }}
      >
        <span className="agent-entry">
          <span>
            <strong>{row.name}</strong>
            {(names.get(row.name) ?? 0) > 1 && `#${row.id}`}
          </span>
          <small>
            {activity !== status[row.state] && `${activity} · `}
            {row.workspaceId ? '独立工作区' : '共享工作区'} · {row.modelId}
          </small>
        </span>
        <span data-state={row.state}>{status[row.state]}</span>
        {selected ? (
          <Check size={15} aria-hidden="true" />
        ) : (
          <ChevronRight size={15} aria-hidden="true" />
        )}
      </button>
    );
  }
  return (
    <div
      id={id}
      ref={panel}
      className="agent-list"
      popover="auto"
      role="dialog"
      aria-label="全部子代理"
      onBeforeToggle={({ newState }) => {
        // 快速重开时浏览器会合并 toggle，提前清空以便重新聚焦。
        if (newState === 'closed') setVisible(false);
      }}
      onToggle={({ newState }) => setVisible(newState === 'open')}
      onKeyDown={navigate}
    >
      {active.length > 0 && (
        <section>
          <h3>当前子代理 · {active.length}</h3>
          {active.map(renderRow)}
        </section>
      )}
      {archived.length > 0 && (
        <section>
          <h3>已归档 · {archived.length}</h3>
          {archived.map(renderRow)}
        </section>
      )}
    </div>
  );
}
