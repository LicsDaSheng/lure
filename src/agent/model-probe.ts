import { type ChatProvider, levelsFor } from '../shared/chat';
import { capabilities, chatModels } from './chat';

// 仅在用户明确确认后发送一次固定消息，不附加项目、会话上下文或工具。
export async function probeModel(provider: ChatProvider, modelId: string) {
  const thinking =
    levelsFor(capabilities(), provider.kind, modelId)[0] ?? 'off';
  const { models, model } = chatModels({ provider, modelId, thinking });
  const definition = models.getModel(model.provider, modelId);
  if (!definition) return false;
  const reply = await models.completeSimple(
    definition,
    {
      messages: [
        { role: 'user', content: 'Reply only with OK.', timestamp: Date.now() },
      ],
    },
    { signal: AbortSignal.timeout(20000), maxRetries: 0, maxTokens: 64 },
  );
  return (
    (reply.stopReason === 'stop' || reply.stopReason === 'length') &&
    reply.content.some((part) => part.type === 'text' && part.text.trim())
  );
}
