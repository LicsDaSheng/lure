// @vitest-environment jsdom
import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useModelPreferences } from '../models/model-preferences';
import {
  models,
  openPicker,
  providerId,
  selectModel,
  setup,
} from './Conversation.test.setup';

afterEach(() => localStorage.removeItem('lure.model-preferences.v1'));

function preferences(
  change: (prefs: ReturnType<typeof useModelPreferences>) => void,
) {
  const { result, unmount } = renderHook(useModelPreferences);
  act(() => change(result.current));
  unmount();
}

test('常用模型仅在对应提供商内稳定置顶，保留按钮文字、分组和可用性过滤', async () => {
  const base = models.providers[0];
  const first = base?.models[0];
  if (!base || !first) throw Error();
  const other = { ...base, id: crypto.randomUUID(), name: '另一网关' };
  preferences((prefs) => {
    for (const id of ['fourth', 'missing', 'second', 'disabled'])
      prefs.toggleFavorite(providerId, id);
  });
  setup(undefined, [
    {
      ...base,
      models: [
        ...base.models,
        { ...first, id: 'third' },
        { ...first, id: 'fourth', missing: true, manual: true },
        { ...first, id: 'missing', missing: true },
      ],
    },
    other,
  ]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const picker = openPicker();
  const labels = () =>
    picker.getAllByRole('button').map((button) => button.textContent);
  expect(labels()).toEqual([
    'DeepSeek',
    '另一网关',
    'second',
    'fourth',
    'first',
    'third',
  ]);
  expect(
    picker
      .getByRole('button', { name: 'second' })
      .querySelector('svg[aria-hidden="true"]'),
  ).not.toBeNull();
  fireEvent.click(picker.getByRole('button', { name: '另一网关' }));
  expect(labels()).toEqual(['DeepSeek', '另一网关', 'first', 'second']);
  expect(screen.getByLabelText('模型').textContent).toBe('选择模型');
});

test('全新对话优先默认模型；同项目新建采用默认档位并关闭快速模式，切回后保持原选项', async () => {
  const base = models.providers[0];
  if (!base) throw Error();
  const codex = {
    ...base,
    id: crypto.randomUUID(),
    name: 'Codex',
    kind: 'openai_codex' as const,
  };
  preferences((prefs) => prefs.toggleDefault(providerId, 'second'));
  const { chat, projectId, send } = setup(undefined, [base, codex]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const choice = () => chat.store.getState().threads[projectId]?.choice;
  expect(choice()).toEqual({ providerId, modelId: 'second', thinking: 'off' });
  const picker = selectModel('first', 'Codex');
  fireEvent.click(picker.getByRole('switch'));
  fireEvent.click(picker.getByRole('button', { name: '高' }));
  const sessionId = crypto.randomUUID();
  send.mockResolvedValueOnce({
    sessionId,
    state: 'idle',
    messages: [],
    truncated: false,
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('消息'), {
      target: { value: '发送' },
    });
    fireEvent.click(screen.getByLabelText('发送消息'));
  });
  preferences((prefs) => prefs.toggleDefault(codex.id, 'first'));
  expect(choice()).toMatchObject({ thinking: 'high', fastMode: true });
  await act(() => chat.selectSession(projectId, null));
  expect(choice()).toEqual({
    providerId: codex.id,
    modelId: 'first',
    thinking: 'medium',
  });
  expect(openPicker().getByRole('switch').getAttribute('aria-checked')).toBe(
    'false',
  );
  await act(() => chat.selectSession(projectId, sessionId));
  expect(choice()).toMatchObject({ thinking: 'high', fastMode: true });
});

test('未手选的初始空白可从设置带回默认；手动选择和恢复的空白草稿不被覆盖', async () => {
  const { chat, projectId, switchTo } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const choice = () => chat.store.getState().threads[projectId]?.choice;
  selectModel('second');
  const other = crypto.randomUUID();
  switchTo(other);
  await screen.findByRole('button', { name: '切换项目：示例' });
  preferences((prefs) => prefs.toggleDefault(providerId, 'first'));
  expect(chat.store.getState().threads[other]?.choice).toEqual({
    providerId,
    modelId: 'first',
    thinking: 'high',
  });
  switchTo(projectId);
  expect(choice()?.modelId).toBe('second');
  await act(() => chat.selectSession(projectId, crypto.randomUUID()));
  expect(choice()).toBeUndefined();
  await act(() => chat.selectSession(projectId, null));
  expect(choice()?.modelId).toBe('second');
});

test('默认提供商不存在时，同项目新对话仍沿用之前的模型和思考档', async () => {
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const choice = { providerId, modelId: 'first', thinking: 'off' as const };
  act(() => chat.patch(projectId, { sessionId: crypto.randomUUID(), choice }));
  preferences((prefs) => prefs.toggleDefault(crypto.randomUUID(), 'second'));
  await act(() => chat.selectSession(projectId, null));
  expect(chat.store.getState().threads[projectId]?.choice).toEqual(choice);
});

test('默认不可用时不切到其他提供商的同名模型，空白草稿和待恢复对话不预选', async () => {
  const base = models.providers[0];
  if (!base) throw Error();
  const other = {
    ...base,
    id: crypto.randomUUID(),
    name: '另一网关',
    enabled: false,
  };
  preferences((prefs) => prefs.toggleDefault(other.id, 'first'));
  const { chat, projectId, send } = setup(undefined, [base, other]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const choice = () => chat.store.getState().threads[projectId]?.choice;
  expect(choice()).toBeUndefined();
  preferences((prefs) => prefs.toggleDefault(providerId, 'disabled'));
  expect(choice()).toBeUndefined();
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '保留草稿' },
  });
  preferences((prefs) => prefs.toggleDefault(providerId, 'second'));
  expect(choice()).toBeUndefined();
  const sessionId = crypto.randomUUID();
  window.lure.chat.history = async () => ({
    sessionId,
    state: 'recovery',
    recoveryId: 'submission:1',
    messages: [],
    truncated: false,
    choice: { providerId, modelId: 'first', thinking: 'off' },
  });
  await act(() => chat.selectSession(projectId, sessionId));
  expect(choice()).toEqual({ providerId, modelId: 'first', thinking: 'off' });
  expect(send).not.toHaveBeenCalled();
});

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
