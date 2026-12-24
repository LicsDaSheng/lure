import {
  Blocks,
  FilePenLine,
  FilePlus2,
  FileText,
  type LucideIcon,
  Network,
  Search,
  Terminal,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { ToolRecord } from '../../src/shared/chat';
import { CodeBlock } from './code-block';
import { CodemodeDetail } from './codemode-detail';
import {
  fileDescription,
  fileFailure,
  fileName,
  isSearch,
} from './coding-words';
import { CommandDetail } from './command-detail';
import type { LoadToolDetail } from './contract';
import { EditDetail, FileDetail } from './file-details';
import { useToolContent } from './use-tool-content';

export type CardProps = { message: ToolRecord; load?: LoadToolDetail };
type Title = { icon: LucideIcon; label: string; target?: string };
export type Card = {
  describe(tool: ToolRecord): Title;
  running?(tool: ToolRecord): string;
  description?(tool: ToolRecord): string | undefined;
  failure?(tool: ToolRecord): string;
  summary?(count: number): string;
  input?(tool: ToolRecord): { code: string; language?: string } | undefined;
  outputLanguage?(tool: ToolRecord): string | undefined;
  detail?: ComponentType<CardProps>;
  expandable?: (tool: ToolRecord) => boolean;
  result?: ComponentType<CardProps>;
  hasResult?: (tool: ToolRecord) => boolean;
};

export function GenericDetail({ message }: CardProps) {
  const card = cardFor(message.name);
  const data = useToolContent(undefined, undefined, message.preview);
  return (
    <CodeBlock
      label={message.status === 'failed' ? '错误' : '工具输出'}
      path={
        message.status === 'failed' ? undefined : card.outputLanguage?.(message)
      }
      data={data}
      limited={message.truncated}
    />
  );
}
export function InputBlock({
  code,
  language,
}: {
  code: string;
  language?: string;
}) {
  const data = useToolContent(undefined, undefined, code);
  return <CodeBlock label="输入" path={language} data={data} />;
}
const fallback: Card = {
  describe: (tool) => ({ icon: Blocks, label: tool.name, target: tool.path }),
  description: (tool) => tool.description,
};

// Register trusted, bundled cards at startup. A name from history is only a lookup key.
const cards = new Map<string, Card>();
export function registerToolCard(name: string, card: Card) {
  if (!name || cards.has(name)) throw Error(`无效或重复的工具卡片：${name}`);
  cards.set(name, card);
  return () => {
    if (cards.get(name) === card) cards.delete(name);
  };
}
export function cardFor(name: string) {
  return cards.get(name) ?? fallback;
}

function fileCard(icon: LucideIcon, label: string): Card {
  return {
    describe: (tool) => ({ icon, label, target: fileName(tool.path) }),
    running: () => `正在${label}`,
    description: fileDescription,
    failure: fileFailure,
    summary: (count) => `${label} ${count} 个文件`,
    detail: FileDetail,
    expandable: (tool) =>
      !!(tool.detailRef || tool.fileError || tool.preview !== undefined),
  };
}
for (const [name, label] of Object.entries({
  notes_list: '笔记目录',
  notes_search: '搜索笔记',
  notes_read: '读取笔记',
  notes_create: '创建笔记',
  notes_update: '更新笔记',
  knowledge_search: '搜索全局知识',
  knowledge_read: '读取全局知识',
})) {
  registerToolCard(name, {
    describe: () => ({
      icon: name.endsWith('_search') ? Search : FileText,
      label,
    }),
    outputLanguage: () => 'json',
    summary: (count) => `${label} ${count} 次`,
  });
}
const agentActions = {
  spawn: '创建子代理',
  send: '发送消息',
  stop: '停止子代理',
  list: '查看子代理列表',
  answer: '读取子代理回复',
  configure: '调整子代理配置',
};
registerToolCard('subagent', {
  describe: ({ agentAction, agent, path }) => ({
    icon: Network,
    label: agentAction ? agentActions[agentAction] : '子代理操作',
    target: agent?.id === 1 ? '主对话' : path,
  }),
  summary: (count) => `${count} 次子代理操作`,
  outputLanguage: () => 'json',
});
registerToolCard('codemode', {
  describe: () => ({ icon: Blocks, label: 'CodeMode' }),
  detail: CodemodeDetail,
  summary: (count) => `CodeMode × ${count}`,
});
registerToolCard('read', fileCard(FileText, '读取'));
registerToolCard('write', fileCard(FilePlus2, '写入'));
registerToolCard('edit', {
  ...fileCard(FilePenLine, '修改'),
  detail: EditDetail,
  expandable: (tool) => !!(tool.changes || tool.editError),
});
registerToolCard('bash', {
  describe: (tool) =>
    isSearch(tool.path)
      ? { icon: Search, label: '搜索', target: tool.path }
      : { icon: Terminal, label: '执行', target: tool.path },
  running: (tool) => (isSearch(tool.path) ? '正在搜索' : '正在执行'),
  description: (tool) => tool.description,
  failure: (tool) => tool.text,
  summary: (count) => `执行 ${count} 条命令`,
  detail: CommandDetail,
});
