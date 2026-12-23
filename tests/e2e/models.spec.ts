import { createServer } from 'node:http';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { temp } from '../fixtures/temp';

test('兼容网关选取目录、批量启停、真实测试确认、默认模型和断开连接', async () => {
  const dir = temp();
  const requests: unknown[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          data: [
            { id: 'chat-a', name: '模型 A' },
            {
              id: 'chat-b',
              name: '模型 B',
              input_modalities: ['text', 'image'],
            },
          ],
        }),
      );
      return;
    }
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({ id: 'probe', model: 'chat-b', choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('未启动测试网关');
  const executablePath = process.env.LURE_BINARY;
  try {
    const app = await electron.launch({
      executablePath,
      args: [
        ...(executablePath ? [] : ['.']),
        `--user-data-dir=${join(dir, 'chromium')}`,
      ],
      env: { ...process.env, LURE_TEST_ROOT: dir, NODE_ENV: 'test' },
    });
    try {
      const page = await app.firstWindow();
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      const enabled = (name: string) =>
        page.getByRole('switch', { name: `启用模型 ${name}` });
      await button('OpenAI 兼容接口').click();
      await page
        .getByLabel('Base URL')
        .fill(`http://127.0.0.1:${address.port}/v1`);
      await button('获取模型列表').click();
      const visionTag = page.getByText('视觉', { exact: true });
      await expect(visionTag).toBeVisible();
      await page.getByLabel('chat-b', { exact: true }).check();
      await page.getByLabel('名称', { exact: true }).fill('本地测试');
      await button('保存并启用').click();
      await expect(enabled('chat-b')).toBeChecked();
      await expect(enabled('chat-a')).not.toBeChecked();
      await expect(page.getByText('1 / 2 个模型可选')).toBeVisible();
      await button('知道了').click();
      await button('支持视觉 1').click();
      await expect(enabled('chat-a')).toHaveCount(0);
      await expect(enabled('chat-b')).toBeChecked();
      await button('chat-b 的更多操作').click();
      const vision = page.getByRole('combobox', { name: '图片输入 chat-b' });
      await expect(vision).toHaveValue('auto');
      await vision.selectOption('false');
      await expect(button('支持视觉 0')).toBeVisible();
      await button('全部 2').click();
      await button('刷新模型').click();
      await button('chat-b 的更多操作').click();
      await expect(vision).toHaveValue('false');
      await vision.selectOption('auto');
      await expect(visionTag).toBeVisible();
      await page.keyboard.press('Escape');
      await button('全部启用').click();
      await expect(enabled('chat-a')).toBeChecked();
      await page.getByLabel('搜索模型').fill('模型 A');
      await button('停用匹配项 (1)').click();
      await expect(enabled('chat-a')).not.toBeChecked();
      await page.getByLabel('搜索模型').clear();
      await expect(enabled('chat-b')).toBeChecked();
      await button('设为常用 chat-b').click();
      await button('chat-b 的更多操作').click();
      await button('设为新对话默认模型').click();
      await expect(page.getByText('新对话默认', { exact: true })).toBeVisible();
      await button('chat-b 的更多操作').click();
      await button('测试模型').click();
      await expect(page.getByText(/产生费用/)).toBeVisible();
      expect(requests).toEqual([]);
      await button('发送测试请求').click();
      await expect(page.getByText(/已收到模型回复/)).toBeVisible({
        timeout: 15000,
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        model: 'chat-b',
        messages: [{ role: 'user', content: 'Reply only with OK.' }],
      });
      expect(requests[0]).not.toHaveProperty('tools');
      await button('完成').click();
      await button('返回模型设置').click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('switch')).toHaveCount(1);
      await button('管理 本地测试').click();
      await button('编辑配置').click();
      await page.getByLabel('名称', { exact: true }).fill('新名称');
      await button('保存修改').click();
      await expect(page.getByRole('heading', { name: '新名称' })).toBeVisible();
      await expect(enabled('chat-a')).not.toBeChecked();
      await expect(enabled('chat-b')).toBeChecked();
      await button('返回模型设置').click();
      await page.setViewportSize({ width: 480, height: 480 });
      await page.getByRole('switch', { name: '启用提供商 新名称' }).click();
      await expect(page.getByText('0 / 2 个模型可选')).toBeVisible();
      await page.getByRole('switch', { name: '启用提供商 新名称' }).click();
      await button('新名称 的更多操作').click();
      await button('断开连接').click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: '断开连接' })
        .click();
      await expect(page.getByText('未连接', { exact: true })).toBeVisible();
      await button('新名称 的更多操作').click();
      await button('删除配置').click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: '删除配置' })
        .click();
      await expect(button('OpenAI 兼容接口')).toBeVisible();
    } finally {
      await app.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
