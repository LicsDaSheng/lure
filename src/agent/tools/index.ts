import {
  defineExtension,
  defineTool,
  type ToolExecutionResult,
} from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import {
  createEditTool,
  createReadTool,
  createWriteTool,
  type EditToolInput,
} from '@earendil-works/pi-durable/tools';
import { FileFailure, ProjectEnv } from './project';

function replace(text: string, edits: EditToolInput['edits']) {
  if (!edits.length) throw new FileFailure('请提供替换内容');
  const ranges = edits
    .map(({ oldText, newText }) => {
      const start = text.indexOf(oldText);
      if (!oldText || start < 0 || text.indexOf(oldText, start + 1) >= 0)
        throw new FileFailure('原文未找到或匹配不唯一');
      return { start, end: start + oldText.length, newText };
    })
    .sort((a, b) => a.start - b.start);
  let cursor = 0;
  let result = '';
  for (const { start, end, newText } of ranges) {
    if (start < cursor) throw new FileFailure('替换范围重叠');
    result += text.slice(cursor, start) + newText;
    cursor = end;
  }
  return result + text.slice(cursor);
}
async function execute(
  env: ExecutionEnv | undefined,
  operation: (env: ProjectEnv) => Promise<{ text: string; summary: string }>,
): Promise<ToolExecutionResult> {
  try {
    if (!(env instanceof ProjectEnv)) throw new FileFailure('项目未授权');
    const { text, summary } = await operation(env);
    return { output: [{ type: 'text', text }], details: { summary } };
  } catch (error) {
    const summary =
      error instanceof FileFailure
        ? error.message
        : '文件操作失败，请检查路径和权限';
    return {
      isError: true,
      output: [{ type: 'text', text: summary }],
      details: { summary },
    };
  }
}
// 沿用 Durable 工具的参数结构与参数修复；执行只经过受限的项目环境。
const read = createReadTool(),
  edit = createEditTool(),
  write = createWriteTool();
export const fileTools = [
  defineTool({
    name: read.name,
    parameters: read.parameters,
    description:
      '读取项目相对路径的 UTF-8 文本。offset 从 1 开始，limit 为行数。',
    execute: ({ path, offset = 1, limit = 2000 }, api) =>
      execute(api.env, async (env) => {
        if (
          !Number.isSafeInteger(offset) ||
          offset < 1 ||
          !Number.isSafeInteger(limit) ||
          limit < 1
        )
          throw new FileFailure('行号和行数必须为正整数');
        const { text } = await env.load(path);
        const lines = text.split('\n');
        const end = offset - 1 + Math.min(limit, 2000);
        const selected = lines.slice(offset - 1, end).join('\n');
        const clipped = selected.length > 12000 || end < lines.length;
        return {
          text: selected.slice(0, 12000) + (clipped ? '\n[输出已截断]' : ''),
          summary: clipped ? '已读取，输出已截断' : '已读取',
        };
      }),
  }),
  defineTool({
    name: edit.name,
    parameters: edit.parameters,
    prepareArguments: edit.prepareArguments,
    description: edit.description,
    execute: ({ path, edits }, api, ctx) =>
      execute(api.env, async (env) => {
        const original = await env.load(path);
        const text = replace(original.text, edits);
        await env.save(path, original, text, ctx.abortSignal);
        const summary = `已替换 ${edits.length} 处`;
        return { text: summary, summary };
      }),
  }),
  defineTool({
    name: write.name,
    parameters: write.parameters,
    description: write.description,
    execute: ({ path, content }, api, ctx) =>
      execute(api.env, async (env) => {
        const original = await env.load(path, true);
        await env.save(path, original, content, ctx.abortSignal);
        const summary = original.info ? '已写入' : '已创建';
        return { text: summary, summary };
      }),
  }),
];
export const fileExtension = defineExtension({
  name: 'lure-project-files',
  tools: fileTools,
});
