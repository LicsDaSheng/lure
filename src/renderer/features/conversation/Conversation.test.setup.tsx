import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { type ReactElement, useRef, useState } from 'react';
import { afterEach, vi } from 'vitest';

import type { Bridge, TranscriptDetail } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import type { Project } from '../../../shared/projects';
import type { LibraryNavigation } from '../library/Library';
import { useTools } from '../workbench/RightSidebar';
import { createTabs } from '../workbench/tabs';
import { Workbench } from '../workbench/Workbench';
import { Conversation } from './Conversation';
import { createChatStore } from './store';

function Tabs({
  children,
}: {
  children: ReactElement<React.ComponentProps<typeof Conversation>>;
}) {
  const [tabs] = useState(createTabs);
  const tools = useTools();
  const library = useRef<LibraryNavigation>(null);
  return (
    <Workbench
      {...children.props}
      tabs={tabs}
      tools={tools}
      library={library}
    />
  );
}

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
// jsdom 不实现 popoverTarget，模拟原生弹窗发出的 toggle 事件。
export function openPicker() {
  if (!window.ResizeObserver) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  const panel = screen.getByLabelText('选择模型');
  panel.style.display = 'block';
  fireEvent(panel, Object.assign(new Event('toggle'), { newState: 'open' }));
  return within(panel);
}

export function selectModel(id = 'first', provider = 'DeepSeek') {
  const picker = openPicker();
  fireEvent.click(picker.getByRole('button', { name: provider }));
  fireEvent.click(picker.getByRole('button', { name: id }));
  return picker;
}

export function setup(
  gitStatus: Bridge['projects']['gitStatus'] = async () => ({
    state: 'not-repository',
  }),
  providers = models.providers,
  detail: TranscriptDetail = 4,
  withTabs = false,
  machine?: Project['machine'],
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
    manage: vi.fn(),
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
        {
          kind: 'openai_codex',
          modelId: 'first',
          levels: ['low', 'medium', 'high'],
          fastMode: true,
        },
        { kind: 'openai_codex', modelId: 'second', levels: ['low'] },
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
      files: {
        list: async () => ({ entries: [], truncated: false }),
        watch: () => () => {},
        read: async () => ({ text: '内容' }),
      },
      library: { run: async () => ({ items: [], total: 0 }) },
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
      project={{ id, name: '示例', path: '/demo', machine }}
      projects={[{ id, name: '示例', path: '/demo', machine }]}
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
  const renderView = (id: string, level = detail) =>
    withTabs ? (
      <Tabs key={id}>{renderChat(id, level)}</Tabs>
    ) : (
      renderChat(id, level)
    );
  const view = render(renderView(projectId));
  return {
    projectId,
    chat,
    usage,
    send,
    queue,
    stop,
    emit,
    switchTo: (id: string, level?: TranscriptDetail) =>
      view.rerender(renderView(id, level)),
  };
}
afterEach(() => {
  cleanup();
  localStorage.removeItem('lure.tools');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'lure');
});
