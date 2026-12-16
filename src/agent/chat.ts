import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import {
  createModels,
  createProvider,
  getSupportedThinkingLevels,
} from '@earendil-works/pi-ai/models';
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import {
  type Conversation,
  type LiveState,
  ROOT_CONVERSATION_ID,
} from '@earendil-works/pi-durable';
import {
  type ChatSnapshot,
  chatChoice,
  levelsFor,
  type ThinkingCatalog,
  type Turn,
} from '../shared/chat';
import { openHarness } from './sessions';

const codex = openaiCodexProvider();
const deepseek = deepseekProvider();
export function capabilities(): ThinkingCatalog {
  return {
    levels: [
      ...codex.getModels().map((m) => ({
        kind: 'openai_codex' as const,
        modelId: m.id,
        levels: getSupportedThinkingLevels(m),
      })),
      ...deepseek.getModels().map((m) => ({
        kind: 'deepseek' as const,
        modelId: m.id,
        levels: getSupportedThinkingLevels(m),
      })),
    ],
  };
}

function chatModels({ provider, modelId, thinking }: Turn) {
  if (!levelsFor(capabilities(), provider.kind, modelId).includes(thinking))
    throw Error('不支持该思考强度');
  const models = createModels();
  const auth = {
    apiKey: {
      name: '本次请求',
      resolve: async () => ({ auth: { apiKey: provider.key } }),
    },
  };
  if (provider.kind === 'openai_codex') {
    if (!codex.getModels().some((m) => m.id === modelId))
      throw Error('未知模型');
    models.setProvider({ ...codex, auth });
    return { models, model: { provider: codex.id, modelId } };
  }
  const official = provider.kind === 'deepseek';
  const id = official ? deepseek.id : provider.id;
  const baseUrl = official ? deepseek.baseUrl : provider.baseUrl;
  if (!baseUrl) throw Error('缺少地址');
  const known = official
    ? deepseek.getModels().find((m) => m.id === modelId)
    : undefined;
  const api = openAICompletionsApi();
  const safeFetch: typeof fetch = (url, init) =>
    fetch(url, { ...init, redirect: 'error' });
  models.setProvider(
    createProvider({
      id,
      baseUrl,
      auth,
      models: [
        known ?? {
          id: modelId,
          name: modelId,
          provider: id,
          baseUrl,
          api: 'openai-completions' as const,
          reasoning: !official,
          input: ['text'],
          contextWindow: 128000,
          maxTokens: 8192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            maxTokensField: 'max_tokens',
            supportsReasoningEffort: true,
          },
        },
      ],
      api: {
        stream: (model, context, options) =>
          api.stream(model, context, { ...options, fetch: safeFetch }),
        streamSimple: (model, context, options) =>
          api.streamSimple(model, context, { ...options, fetch: safeFetch }),
      },
    }),
  );
  return { models, model: { provider: id, modelId } };
}

async function transcript(
  root: Conversation,
  state: ChatSnapshot['state'],
): Promise<ChatSnapshot> {
  const page = await root.entries({}, 101, undefined, ctx);
  const messages: ChatSnapshot['messages'] = [];
  let choice: ChatSnapshot['choice'];
  for (const entry of page.items.slice(0, 100).reverse()) {
    if (entry.kind === 'lure.input')
      choice = chatChoice.safeParse(entry.data).data;
    for (const message of entry.model ?? []) {
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .map((part) => (part.type === 'text' ? part.text : ''))
              .join('');
      if (text)
        messages.push({
          id: String(entry.id),
          role: message.role,
          text,
          ...(message.role === 'assistant' && { modelId: message.model }),
        });
    }
  }
  return { messages, choice, state, truncated: page.items.length > 100 };
}

export async function readChat(dir: string) {
  const harness = await openHarness(dir, { models: createModels() }, true);
  try {
    const root = await harness.conversation(ROOT_CONVERSATION_ID, ctx);
    if (!root) throw Error('会话缺失');
    const pending = await harness.inspect(ctx);
    return await transcript(
      root,
      pending.tasks.length || pending.submissions.length ? 'recovery' : 'idle',
    );
  } finally {
    await harness.close(ctx);
  }
}

export async function sendChat(
  dir: string,
  input: Turn,
  signal: AbortSignal,
  progress: (frame: { partial: string }) => void,
  existing = false,
) {
  const source = chatModels(input);
  const harness = await openHarness(dir, source, false, existing);
  try {
    const { tasks, submissions } = await harness.inspect(ctx);
    if (tasks.length || submissions.length) throw Error('有待恢复的任务');
    const root = existing
      ? await harness.conversation(ROOT_CONVERSATION_ID, ctx)
      : await harness.root(ctx, { agent: { model: source.model } });
    if (!root) throw Error('会话缺失');
    await root.configure(
      {
        model: source.model,
        thinkingLevel: input.thinking,
        tools: [],
        compaction: { enabled: false },
      },
      ctx,
    );
    const watch = await root.watch(ctx);
    let previous = '';
    watch.start(async (call) => {
      if (call.kind !== 'value' || signal.aborted) return;
      const live = call.value.docs['pi.live'] as LiveState | undefined;
      const partial = live?.generation?.message?.content
        ?.map((part) => (part.type === 'text' ? part.text : ''))
        .join('');
      if (partial && partial !== previous) {
        previous = partial;
        progress({ partial });
      }
    });
    const abort = () => {
      void root.abort(ctx).catch(() => {});
    };
    try {
      signal.throwIfAborted();
      const submission = await root.submit(
        {
          type: 'input',
          content: input.text,
          whenBusy: 'reject',
          entry: {
            kind: 'lure.input',
            data: {
              providerId: input.provider.id,
              modelId: input.modelId,
              thinking: input.thinking,
            },
          },
        },
        ctx,
      );
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      const result = await submission.wait(ctx);
      return await transcript(
        root,
        result.status === 'done'
          ? 'idle'
          : result.reason === 'aborted'
            ? 'aborted'
            : 'failed',
      );
    } finally {
      signal.removeEventListener('abort', abort);
      await watch.stop();
    }
  } finally {
    await harness.close(ctx);
  }
}
