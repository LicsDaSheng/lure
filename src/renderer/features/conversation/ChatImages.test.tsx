// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import {
  models,
  selectModel as select,
  setup,
} from './Conversation.test.setup';

const png = new File(['png'], 'image.png', { type: 'image/png' });
const jpg = new File(['jpg'], 'photo.jpg', { type: 'image/jpeg' });
const image = { mimeType: 'image/png' as const, data: btoa('png') };
const photo = { mimeType: 'image/jpeg' as const, data: btoa('jpg') };
async function start() {
  const view = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  select('first');
  const input = screen.getByLabelText('消息') as HTMLTextAreaElement;
  const paste = (...files: File[]) =>
    fireEvent.paste(input, { clipboardData: { files } });
  return { ...view, input, paste };
}

test('Codex 旧版能力表不误报模型不支持，新版 gpt-6.2-astra 可发送图片', async () => {
  const modelId = 'gpt-6.2-astra';
  const kind = 'openai_codex';
  const provider = models.providers[0];
  const model = provider?.models[0];
  if (!provider || !model) throw Error('缺少测试模型');
  const { chat, send } = setup(undefined, [
    { ...provider, kind, models: [{ ...model, id: modelId }] },
  ]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  function catalog(vision?: boolean) {
    act(() =>
      chat.store.setState({
        catalog: { levels: [{ kind, modelId, levels: ['high'], vision }] },
      }),
    );
  }
  catalog();
  select(modelId);
  const input = screen.getByLabelText('消息');
  fireEvent.paste(input, { clipboardData: { files: [png] } });
  await screen.findByAltText('图片 1');
  expect(screen.getByRole('alert').textContent).toContain('重新启动 Lure');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).not.toHaveBeenCalled();
  catalog(true);
  expect(screen.queryByRole('alert')).toBeNull();
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ modelId, images: [image] }),
  );
});

test('同名兼容模型按各自网关的图片设置判断，手动开关优先于自动识别', async () => {
  const base = models.providers[0];
  const model = base?.models[0];
  if (!base || !model) throw Error('缺少测试模型');
  const gateway = { ...base, kind: 'openai_compatible' as const };
  const enabled = crypto.randomUUID();
  const { send } = setup(undefined, [
    {
      ...gateway,
      name: '关闭',
      models: [{ ...model, reportedVision: true, visionOverride: false }],
    },
    {
      ...gateway,
      id: crypto.randomUUID(),
      name: '自动',
      models: [{ ...model, reportedVision: true }],
    },
    {
      ...gateway,
      id: enabled,
      name: '开启',
      models: [{ ...model, visionOverride: true }],
    },
  ]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  select('first', '关闭');
  const input = screen.getByLabelText('消息');
  fireEvent.paste(input, { clipboardData: { files: [png] } });
  await screen.findByAltText('图片 1');
  expect(screen.getByRole('alert').textContent).toContain('模型设置');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).not.toHaveBeenCalled();
  select('first', '自动');
  expect(screen.queryByRole('alert')).toBeNull();
  select('first', '开启');
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      providerId: enabled,
      modelId: 'first',
      images: [image],
    }),
  );
});

test('保留普通粘贴，图片草稿按对话隔离，切换到视觉模型后可发送纯图片', async () => {
  const { input, chat, projectId, paste, send } = await start();
  expect(
    fireEvent.paste(input, {
      clipboardData: { items: [{ kind: 'string', type: 'text/plain' }] },
    }),
  ).toBe(true);
  select('second');
  expect(paste(png, jpg)).toBe(false);
  await screen.findByText(/当前模型不支持图片/);
  await screen.findByAltText('图片 2');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).not.toHaveBeenCalled();
  await act(async () => chat.selectSession(projectId, crypto.randomUUID()));
  expect(screen.queryByAltText('图片 2')).toBeNull();
  await act(async () => chat.selectSession(projectId, null));
  expect(screen.getByAltText('图片 2').getAttribute('src')).toBe(
    `data:image/jpeg;base64,${photo.data}`,
  );
  fireEvent.click(screen.getByLabelText('移除图片 1'));
  select('first');
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ text: '', images: [photo] }),
  );
  expect(screen.queryByLabelText('移除图片 1')).toBeNull();
  const bubble = screen.getByLabelText('你的消息');
  await within(bubble).findByAltText('图片 1');
  expect(bubble.querySelector('.chat-user-bubble')).toBeNull();
  expect(chat.source.image).not.toHaveBeenCalled();
});

test('限制图片格式、大小与数量，未确认发送时恢复图文草稿', async () => {
  const { input, paste, send } = await start();
  paste(new File(['svg'], 'bad.svg', { type: 'image/svg+xml' }));
  expect(screen.getByRole('alert').textContent).toContain('仅支持');
  const large = new File([], 'huge.png', { type: 'image/png' });
  Object.defineProperty(large, 'size', { value: 20 * 1024 * 1024 + 1 });
  paste(large);
  expect(screen.getByRole('alert').textContent).toContain('20 MB');
  paste(png, jpg, png, jpg, png);
  expect(screen.getByRole('alert').textContent).toContain('最多添加 4 张');
  fireEvent.change(input, { target: { value: '比较截图' } });
  paste(png);
  paste(jpg);
  await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
  send.mockRejectedValueOnce(Error('unavailable'));
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ text: '比较截图', images: [image, photo] }),
  );
  await screen.findByText(/操作未确认/);
  expect(input.value).toBe('比较截图');
  expect(screen.getAllByLabelText(/移除图片/)).toHaveLength(2);
});

test('补充和后续都提交图片，展开队列、打开历史时按引用读取', async () => {
  const { input, paste, chat, projectId, send, queue, emit } = await start();
  send.mockReturnValue(new Promise(() => {}));
  vi.mocked(chat.source.image).mockResolvedValue(image);
  fireEvent.change(input, { target: { value: '开始' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  const runId = send.mock.calls[0]?.[0].runId ?? '';
  for (const mode of ['steer', 'followUp']) {
    paste(png);
    await screen.findByAltText('图片 1');
    fireEvent.keyDown(input, { key: 'Enter', altKey: mode === 'followUp' });
    expect(queue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: { mode, text: '', images: [image] },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText('移除图片 1')).toBeNull(),
    );
  }
  const target = { projectId, sessionId: runId, runId, partial: '' };
  act(() =>
    emit({
      ...target,
      sequence: 1,
      queued: [{ id: '2', mode: 'followUp', text: '', imageCount: 1 }],
    }),
  );
  expect(chat.source.image).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/1 张图片/));
  await screen.findByAltText('图片 1');
  expect(chat.source.image).toHaveBeenCalledWith(projectId, runId, {
    kind: 'queued',
    id: '2',
    index: 0,
  });
  act(() =>
    emit({
      ...target,
      sequence: 2,
      queued: [],
      records: [{ id: '4', role: 'user', text: '历史截图', imageCount: 1 }],
    }),
  );
  await screen.findByAltText('图片 1');
  expect(chat.source.image).toHaveBeenLastCalledWith(projectId, runId, {
    kind: 'entry',
    id: '4',
    index: 0,
  });
});
