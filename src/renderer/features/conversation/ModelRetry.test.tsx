// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { ChatSnapshot, ModelRetry } from '../../../shared/chat';
import { selectModel, setup } from './Conversation.test.setup';

const waiting: ModelRetry = {
  phase: 'waiting',
  attempt: 1,
  maxRetries: 3,
  reason: 'service',
};

async function start() {
  const view = setup(undefined, undefined, 1);
  await screen.findByRole('button', { name: '切换项目：示例' });
  let finish!: (value: ChatSnapshot) => void;
  view.send.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  selectModel();
  const input = screen.getByLabelText('消息');
  fireEvent.change(input, { target: { value: '检查文件' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  const runId = view.send.mock.calls[0]?.[0].runId ?? '';
  const frame = {
    projectId: view.projectId,
    sessionId: runId,
    runId,
    partial: '',
  };
  return { ...view, input, frame, finish };
}

test('自动重试原地倒计时，调度到期不自行发送，收到内容后提示恢复两秒', async () => {
  const { input, frame, emit, send } = await start();
  vi.useFakeTimers();
  fireEvent.change(input, { target: { value: '未发草稿' } });
  act(() =>
    emit({
      ...frame,
      sequence: 1,
      retry: { ...waiting, retryAt: Date.now() + 2000 },
    }),
  );
  const status = screen.getByText(/模型服务暂时不可用/);
  expect(status.textContent).toBe('模型服务暂时不可用，2 秒后自动重试（1/3）');
  expect(screen.queryByText('正在生成…')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: '重试并继续' })).toBeNull();
  act(() => vi.advanceTimersByTime(1000));
  expect(status.textContent).toContain('1 秒后');
  act(() => vi.advanceTimersByTime(1000));
  expect(status.textContent).toContain('即将自动重试');
  act(() =>
    emit({
      ...frame,
      sequence: 2,
      retry: { phase: 'retrying', attempt: 1, maxRetries: 3 },
    }),
  );
  expect(screen.getByText('正在重试模型请求（1/3）')).toBeDefined();
  act(() => emit({ ...frame, sequence: 3, retry: null, partial: '结果' }));
  expect(screen.queryByText(/正在重试/)).toBeNull();
  expect(screen.getByText('模型请求已恢复')).toBeDefined();
  expect(screen.getByText('正在生成…')).toBeDefined();
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.queryByText('模型请求已恢复')).toBeNull();
  expect(screen.getByDisplayValue('未发草稿')).toBe(input);
  expect(screen.getAllByLabelText('你的消息')).toHaveLength(1);
  expect(send).toHaveBeenCalledOnce();
});

test('切换对话不串状态，停止等待后忽略迟到的重试帧，不误报恢复', async () => {
  const { chat, projectId, frame, emit, finish, stop } = await start();
  act(() => emit({ ...frame, sequence: 1, retry: waiting }));
  await act(async () => chat.selectSession(projectId, null));
  expect(screen.queryByText(/自动重试/)).toBeNull();
  act(() => emit({ ...frame, sequence: 2, retry: { ...waiting, attempt: 2 } }));
  await act(async () => chat.selectSession(projectId, frame.sessionId));
  expect(screen.getByText(/自动重试（2\/3）/)).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
  expect(stop).toHaveBeenCalledWith(projectId, frame.runId, frame.sessionId);
  act(() => emit({ ...frame, sequence: 3, retry: waiting }));
  expect(screen.queryByText(/自动重试/)).toBeNull();
  expect(screen.getByText('正在停止…')).toBeDefined();
  await act(async () =>
    finish({ state: 'aborted', messages: [], truncated: false }),
  );
  expect(screen.queryByText(/已恢复/)).toBeNull();
  expect(screen.getByText('已停止生成。')).toBeDefined();
});

test('失败显示实际重试次数，切换模型需再确认，继续沿用原任务和草稿', async () => {
  const { frame, input, emit, finish, send } = await start();
  act(() => emit({ ...frame, sequence: 1, retry: { ...waiting, attempt: 3 } }));
  fireEvent.change(input, { target: { value: '下一条消息' } });
  await act(async () =>
    finish({
      sessionId: frame.sessionId,
      state: 'failed',
      truncated: false,
      messages: [{ id: '1', role: 'user', text: '检查文件' }],
      failure: 'model_error',
      modelError: 'rate_limit',
      retries: 3,
      continueId: '42',
    }),
  );
  expect(screen.queryByText(/已恢复/)).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(
    '模型服务限流，已自动重试 3 次',
  );
  const switchModel = screen.getByRole('button', { name: '切换模型' });
  expect(switchModel.getAttribute('popovertarget')).toBe(
    screen.getByLabelText('选择模型').id,
  );
  fireEvent.click(switchModel);
  selectModel('second');
  expect(send).toHaveBeenCalledOnce();
  send.mockReturnValueOnce(new Promise(() => {}));
  fireEvent.click(screen.getByRole('button', { name: '重试并继续' }));
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sessionId: frame.sessionId,
      continueId: '42',
      modelId: 'second',
    }),
  );
  expect(screen.getByDisplayValue('下一条消息')).toBe(input);
  expect(screen.getAllByLabelText('你的消息')).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('切到轨迹仍显示实时重试；成功后只在原调用标出重试次数', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  act(() =>
    chat.patch(projectId, {
      sessionId: 's',
      run: {
        id: 'run',
        partial: '',
        text: '处理',
        stopping: false,
        sequence: 1,
        retry: waiting,
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '轨迹', pressed: false }));
  const trace = within(screen.getByRole('region', { name: '轨迹记录' }));
  expect(trace.getByRole('status').textContent).toContain('自动重试（1/3）');
  act(() =>
    chat.patch(projectId, {
      run: undefined,
      snapshot: {
        state: 'idle',
        truncated: false,
        messages: [
          { id: '1', role: 'user', text: '处理' },
          {
            id: '2',
            role: 'assistant',
            text: '已完成',
            modelCall: { modelId: 'first', retries: 1 },
          },
        ],
      },
    }),
  );
  expect(trace.queryByRole('status')).toBeNull();
  expect(
    trace.getByRole('button', { name: /重试 1 次.*已完成/ }),
  ).toBeDefined();
  expect(trace.getAllByRole('button')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '关闭轨迹' }));
  expect(screen.getByText('模型请求已恢复')).toBeDefined();
});
