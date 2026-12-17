import { cleanup, render } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import type { Bridge, TranscriptDetail } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import { Conversation } from './Conversation';
import { createChatStore } from './store';

export const providerId = crypto.randomUUID();
export const models: ModelSnapshot = {
  login: { state: 'idle', manual: false },
  providers: [
    {
      id: providerId,
      kind: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      credential: 'saved',
      enabled: true,
      refresh: 'ready',
      models: ['first', 'second', 'disabled'].map((id) => ({
        id,
        name: id,
        source: 'remote',
        missing: false,
        manual: false,
        enabled: id !== 'disabled',
      })),
    },
  ],
};
export function setup(
  gitStatus: Bridge['projects']['gitStatus'] = async () => ({
    state: 'not-repository',
  }),
  providers = models.providers,
  detail: TranscriptDetail = 4,
) {
  const projectId = crypto.randomUUID();
  const usage = vi.fn<Bridge['models']['usage']>().mockResolvedValue({
    kind: 'deepseek',
    balances: [{ currency: 'CNY', total: '12.34' }],
  });
  let emit: Parameters<Bridge['chat']['subscribe']>[0] = () => {};
  const send = vi.fn<Bridge['chat']['send']>();
  const stop = vi.fn<Bridge['chat']['stop']>().mockResolvedValue(undefined);
  const queue = vi.fn<Bridge['chat']['queue']>().mockResolvedValue(undefined);
  const bridge: Bridge['chat'] = {
    recover: vi.fn(),
    compact: vi.fn(),
    list: async () => [],
    history: async () => ({ state: 'idle', messages: [], truncated: false }),
    older: vi.fn(),
    toolDetail: vi.fn(),
    image: vi.fn(),
    levels: async () => ({
      levels: [
        {
          kind: 'deepseek',
          modelId: 'first',
          levels: ['off', 'high'],
          vision: true,
        },
        { kind: 'deepseek', modelId: 'second', levels: ['off'], vision: false },
      ],
    }),
    send,
    queue,
    stop,
    subscribe: (fn) => {
      emit = fn;
      return () => {};
    },
  };
  Object.defineProperty(window, 'lure', {
    value: {
      chat: bridge,
      projects: {
        gitStatus,
        workspaces: async () => ({ branches: ['main'], worktrees: [] }),
      },
      models: { usage },
    },
    configurable: true,
  });
  const chat = createChatStore();
  chat.subscribe();
  const renderChat = (id: string, level = detail) => (
    <Conversation
      key={id}
      project={{ id, name: '示例', path: '/demo' }}
      projects={[{ id, name: '示例', path: '/demo' }]}
      onChoose={vi.fn()}
      onAdd={vi.fn()}
      adding={false}
      chat={chat}
      detail={level}
      models={{ ...models, providers }}
      ready
      configure={() => {}}
    />
  );
  const view = render(renderChat(projectId));
  return {
    projectId,
    chat,
    usage,
    send,
    queue,
    stop,
    emit,
    switchTo: (id: string, level?: TranscriptDetail) =>
      view.rerender(renderChat(id, level)),
  };
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'lure');
});
