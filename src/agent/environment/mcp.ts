import type { Context } from '@earendil-works/chord/context';
import { defineTool, type Extension } from '@earendil-works/pi-durable';
import { type Connection, openProcess } from '@earendil-works/pi-env';
import {
  createMcpToolName,
  limitMcpContent,
  McpClient,
  normalizeMcpInputSchema,
  PipeTransport,
  toMcpModelContent,
} from '@earendil-works/pi-mcp';

// 一个运行拥有自己的 MCP 客户端和子进程；并行会话只共享底层连接。
export async function openMcp(
  connection: Connection,
  cwd: string,
  argv: string[],
  signal?: AbortSignal,
) {
  const client = new McpClient({
    name: 'lure',
    version: '1',
    connectTimeoutMs: 15000,
    requestTimeoutMs: 60000,
  });
  const transport = new PipeTransport({
    open: (handlers) => openProcess(connection, { cwd, argv, ...handlers }),
    maxMessageBytes: 4 * 1024 * 1024,
    closeTimeoutMs: 500,
  });
  const abort = () => void client.close().catch(() => {});
  const close = async () => {
    signal?.removeEventListener('abort', abort);
    await client.close();
  };
  const call = async (
    name: string,
    args: Record<string, unknown>,
    ctx: Context,
  ) => {
    const result = await client.callTool(name, args, {
      signal: ctx.abortSignal,
    });
    const { content } = await limitMcpContent(
      await toMcpModelContent('project', result),
    );
    return { output: content, isError: result.isError === true };
  };
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    await client.connect(transport);
    const names = new Set<string>();
    const tools = (await client.listTools({ signal })).map((tool) => {
      const name = createMcpToolName('project', tool.name, (id) =>
        names.has(id),
      );
      names.add(name);
      return defineTool({
        name,
        description: tool.description ?? tool.name,
        parameters: normalizeMcpInputSchema(tool.inputSchema),
        replay: 'unsafe',
        execute: (args, _api, ctx) =>
          call(tool.name, args as Record<string, unknown>, ctx),
      });
    });
    const extension: Extension = { name: 'lure.mcp', tools };
    return { extension, close, call };
  } catch (error) {
    await close();
    throw error;
  }
}
