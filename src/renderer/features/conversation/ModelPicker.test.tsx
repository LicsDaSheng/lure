// @vitest-environment jsdom
import { act, fireEvent, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import {
  models,
  openPicker,
  selectModel,
  setup,
} from './Conversation.test.setup';

test('悬停和方向键只预览；点击同名模型时按供应商切换，关闭加速并取中间档', async () => {
  const base = models.providers[0];
  if (!base) throw Error();
  const codex = {
    ...base,
    id: crypto.randomUUID(),
    kind: 'openai_codex' as const,
    name: 'Codex',
  };
  const { chat, projectId } = setup(undefined, [codex, base]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const picker = selectModel('first', 'Codex');
  const button = (name: string) => picker.getByRole('button', { name });
  fireEvent.click(picker.getByRole('switch'));
  fireEvent.click(button('高'));
  const choice = () => chat.store.getState().threads[projectId]?.choice;
  expect(choice()).toMatchObject({
    providerId: codex.id,
    thinking: 'high',
    fastMode: true,
  });
  vi.useFakeTimers();
  fireEvent.pointerEnter(button('DeepSeek'));
  act(() => vi.advanceTimersByTime(151));
  expect(picker.queryByRole('switch')).toBeNull();
  expect(choice()?.providerId).toBe(codex.id);
  fireEvent.keyDown(button('DeepSeek'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(button('first'));
  fireEvent.keyDown(button('first'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(button('second'));
  expect(choice()?.fastMode).toBe(true);
  act(() =>
    chat.store.setState({
      catalog: {
        levels: [
          {
            kind: 'deepseek',
            modelId: 'first',
            levels: ['off', 'low', 'high'],
          },
        ],
      },
    }),
  );
  fireEvent.click(button('first'));
  expect(choice()).toEqual({
    providerId: base.id,
    modelId: 'first',
    thinking: 'low',
  });
  fireEvent.click(button('高'));
  fireEvent.click(button('first'));
  expect(choice()?.thinking).toBe('high');
});

test('兼容服务按实例分组，隐藏停用或空组，从预览直接选档也提交对应模型', async () => {
  const base = models.providers[0];
  if (!base) throw Error();
  const gateway = {
    ...base,
    name: '网关一',
    kind: 'openai_compatible' as const,
  };
  const other = {
    ...gateway,
    id: crypto.randomUUID(),
    name: '网关二',
    credential: 'none' as const,
  };
  const { chat, projectId } = setup(undefined, [
    gateway,
    other,
    {
      ...gateway,
      id: crypto.randomUUID(),
      name: '断开',
      credential: 'missing',
    },
    { ...gateway, id: crypto.randomUUID(), name: '停用', enabled: false },
    { ...gateway, id: crypto.randomUUID(), name: '空组', models: [] },
  ]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const picker = openPicker();
  expect(picker.queryByText(/断开|停用|空组/)).toBeNull();
  expect(picker.getByText('网关一')).toBeDefined();
  fireEvent.click(picker.getByText('网关二'));
  fireEvent.focus(picker.getByRole('button', { name: 'first' }));
  expect(chat.store.getState().threads[projectId]?.choice).toBeUndefined();
  fireEvent.click(picker.getByText('中'));
  expect(chat.store.getState().threads[projectId]?.choice).toEqual({
    providerId: other.id,
    modelId: 'first',
    thinking: 'medium',
  });
});
