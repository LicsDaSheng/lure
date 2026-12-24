import { createServer } from 'node:http';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { temp } from '../fixtures/temp';

test('子代理后台运行：重连、硬中断、确认恢复、单次回报及归档重开', async () => {
  const dir = temp();
  const requests: string[] = [];
  const childModels: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ data: [{ id: 'fixture' }, { id: 'review-model' }] }),
      );
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages, model } = JSON.parse(Buffer.concat(chunks).toString());
    const { role, content } = messages.at(-1);
    requests.push(role === 'tool' ? '创建回执' : content);
    const spawn = content === '请派助手';
    const child = content === '独立检查';
    if (child || content === '追问') childModels.push(model);
    const delta = spawn
      ? {
          tool_calls: [
            {
              index: 0,
              id: 'task_1',
              type: 'function',
              function: {
                name: 'subagent',
                arguments: JSON.stringify({
                  action: 'spawn',
                  name: '检查员',
                  task: '独立检查',
                  model: 'review-model',
                }),
              },
            },
          ],
        }
      : {
          content: child
            ? '检查通过'
            : role === 'tool'
              ? '主任务完成'
              : content === '追问'
                ? '追问结果'
                : '汇总完成',
        };
    const chunk = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: 'fixture', model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (child && requests.filter((value) => value === content).length === 1) {
      res.write(chunk({ role: 'assistant', content: '正在检查' }, null));
      return;
    }
    res.end(
      `${chunk({ role: 'assistant', ...delta }, null)}${chunk({}, spawn ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('模拟网关未启动');
    const executablePath = process.env.LURE_BINARY;
    const app = await electron.launch({
      executablePath,
      args: [
        ...(executablePath ? [] : ['.']),
        `--user-data-dir=${join(dir, 'chromium')}`,
      ],
      env: { ...process.env, NODE_ENV: 'test', LURE_TEST_ROOT: dir },
    });
    try {
      const page = await app.firstWindow();
      await app.evaluate(({ dialog, safeStorage }, folder) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [folder],
        });
        safeStorage.isEncryptionAvailable = () => true;
        safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
        safeStorage.encryptString = (value) => Buffer.from(value).reverse();
        safeStorage.decryptString = (value) =>
          Buffer.from(value).reverse().toString();
      }, temp());
      await page.evaluate(async (baseUrl) => {
        await window.lure.models.save({
          kind: 'openai_compatible',
          baseUrl,
          modelIds: ['fixture', 'review-model'],
          name: '模拟网关',
          apiKey: 'fixture-only',
        });
        await window.lure.projects.open();
      }, `http://127.0.0.1:${address.port}/v1`);
      await page.reload();
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      for (const name of ['模型', '模拟网关', 'fixture'])
        await button(name).click();
      await page.keyboard.press('Escape');
      await expect(button('子代理协作')).toHaveCount(0);
      await expect(page.getByLabel('子代理权限上限')).toHaveCount(0);
      await page.getByLabel('消息', { exact: true }).fill('请派助手');
      await button('发送消息').click();
      await expect(page.getByText('主任务完成', { exact: true })).toBeVisible();
      await page.reload();
      await button('打开子代理 检查员 · 运行中').click();
      await expect(page.getByText('独立检查', { exact: true })).toBeVisible();
      await button('返回主对话').click();
      expect(requests).toHaveLength(3);
      // 只中断本次测试实例的 Agent，重开历史不得触发恢复。
      const pid = await app.evaluate(
        ({ app }) =>
          app.getAppMetrics().find((m) => m.name === 'Lure Agent')?.pid,
      );
      if (!pid) throw Error('未找到测试 Agent');
      process.kill(pid, 'SIGKILL');
      const resume = page.getByRole('button', { name: /恢复任务/ });
      await expect(resume).toBeVisible({ timeout: 15000 });
      await expect(page.getByRole('main')).toHaveAttribute(
        'data-agent-ready',
        'true',
      );
      await page.reload();
      await expect(resume).toBeVisible();
      await expect(button('打开子代理 检查员 · 待恢复')).toBeVisible();
      expect(requests).toHaveLength(3);
      await resume.click();
      await expect(page.getByText('汇总完成', { exact: true })).toBeVisible();
      await expect(page.getByText('检查通过', { exact: true })).toHaveCount(1);
      expect(requests).toHaveLength(5);
      expect(requests.filter((request) => request === '请派助手')).toHaveLength(
        1,
      );
      await button('打开子代理 检查员 · 已完成').click();
      await expect(
        page.getByText('已回报主对话', { exact: true }),
      ).toBeVisible();
      await button('子代理详情与管理').click();
      await button('归档子代理').click();
      await expect(button('取消归档')).toBeEnabled();
      await page.reload();
      await expect(page.getByText('汇总完成', { exact: true })).toBeVisible();
      await expect(page.getByLabel('子代理列表')).toHaveCount(0);
      await expect(button('已归档的子代理')).toBeVisible();
      await button('检查员').click();
      await expect(button('取消归档')).toBeEnabled();
      await expect(page.getByText('独立检查', { exact: true })).toHaveCount(1);
      expect(requests).toHaveLength(5);
      await page.getByLabel('子代理消息').fill('追问');
      await button('发送给子代理').click();
      await expect(page.getByText('追问结果', { exact: true })).toBeVisible();
      await button('返回主对话').click();
      await expect(button('打开子代理 检查员 · 已完成')).toBeVisible();
      await expect(page.getByText('追问结果', { exact: true })).toHaveCount(0);
      const draft = page.getByLabel('消息', { exact: true });
      await draft.fill('结合这条结论检查');
      await button('检查员').click();
      await button('切换收件人').click();
      const picker = page.getByRole('dialog', { name: '全部子代理' });
      await expect(picker).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await button('引用到主对话').click();
      await expect(draft).toHaveValue(
        '结合这条结论检查\n\n> 子代理「检查员」\n> 追问结果\n\n',
      );
      await expect(draft).toBeFocused();
      expect(requests).toHaveLength(6);
      expect(childModels).toEqual([
        'review-model',
        'review-model',
        'review-model',
      ]);
    } finally {
      await app.close();
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
