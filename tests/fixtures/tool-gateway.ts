import { vi } from 'vitest';
export const input = {
  provider: {
    kind: 'openai_compatible' as const,
    id: crypto.randomUUID(),
    key: 'fixture',
    baseUrl: 'https://fixture.invalid/v1',
  },
  modelId: 'fixture',
  thinking: 'off' as const,
  text: '处理项目文件',
};
type ToolCall = [string, object];
export function orderedGateway(calls: ToolCall[]) {
  return gateway((completed) => calls.slice(completed, completed + 1));
}
export function gateway(
  calls: ToolCall[] | ((completed: number) => ToolCall[]),
  rounds = 1,
  unavailable = new Set<number>(),
) {
  const bodies: {
    tools?: { function: { name: string } }[];
    messages: { role: string; content: string }[];
  }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (unavailable.has(bodies.length)) {
        return Response.json(
          { error: { message: 'Service temporarily unavailable' } },
          { status: 503 },
        );
      }
      const completed = body.messages.filter(
        (m: { role: string }) => m.role === 'tool',
      ).length;
      const batch =
        typeof calls === 'function'
          ? calls(completed)
          : completed < rounds
            ? calls
            : [];
      const tools = body.tools?.length && batch.length;
      const delta = tools
        ? {
            role: 'assistant',
            content: '开始处理',
            tool_calls: batch.map(([name, args], index) => ({
              index,
              id: `call_${bodies.length}_${index}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            })),
          }
        : { role: 'assistant', content: '已完成' };
      const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      return new Response(
        `${chunk(delta, null)}${chunk({}, tools ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    }),
  );
  return bodies;
}
