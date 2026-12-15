import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
export const selection = { provider: 'offline', modelId: 'probe' };
export function offline() {
  const models = createModels();
  let calls = 0;
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const api = 'openai-completions';
  const baseUrl = 'https://offline.invalid';
  const { provider, modelId } = selection;
  function stream() {
    calls++;
    const out = createAssistantMessageEventStream();
    out.push({
      type: 'done',
      reason: 'stop',
      message: {
        role: 'assistant',
        provider,
        api,
        model: modelId,
        content: [{ type: 'text', text: '离线验证成功' }],
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
        stopReason: 'stop',
        timestamp: Date.now(),
      },
    });
    return out;
  }
  models.setProvider(
    createProvider({
      id: provider,
      name: '本地自检',
      baseUrl,
      auth: {
        apiKey: { name: '无需凭据', resolve: async () => ({ auth: {} }) },
      },
      models: [
        {
          id: modelId,
          name: '离线',
          api,
          provider,
          baseUrl,
          reasoning: false,
          input: ['text'],
          cost,
          contextWindow: 128000,
          maxTokens: 4096,
        },
      ],
      api: { stream, streamSimple: stream },
    }),
  );
  return { models, count: () => calls };
}
