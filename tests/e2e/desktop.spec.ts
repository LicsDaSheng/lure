import { createServer } from 'node:http';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { temp } from '../fixtures/temp';

test('沙箱、离线 Agent、主题持久化与正常退出', async () => {
  const dir = temp();
  const executablePath = process.env.LURE_BINARY;
  for (const initial of ['light', 'dark']) {
    const app = await electron.launch({
      executablePath,
      args: [
        ...(executablePath ? [] : ['.']),
        `--user-data-dir=${join(dir, 'chromium')}`,
      ],
      env: { ...process.env, LURE_TEST_ROOT: dir, NODE_ENV: 'test' },
    });
    let activePid: number | undefined;
    try {
      const page = await app.firstWindow();
      await expect(page.locator('html')).toHaveAttribute('data-theme', initial);
      expect(
        await page.evaluate(() => [
          typeof Reflect.get(window, 'require'),
          typeof Reflect.get(window, 'process'),
        ]),
      ).toEqual(['undefined', 'undefined']);
      await page.getByRole('button', { name: '稍后配置' }).click();
      await expect(page.getByText('离线验证成功')).toBeVisible({
        timeout: 15000,
      });
      const pid = await app.evaluate(
        ({ app }) =>
          app.getAppMetrics().find((m) => m.name === 'Lure Agent')?.pid,
      );
      expect(pid).toBeDefined();
      if (initial === 'light' && pid) {
        process.kill(pid, 'SIGKILL');
        await expect(page.getByText('连接中断')).toBeVisible();
        await page.getByRole('button', { name: '重试' }).click();
        await expect(page.getByText('离线验证成功')).toBeVisible({
          timeout: 15000,
        });
        await page.getByRole('button', { name: '设置', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: '通用设置' }),
        ).toBeVisible();
        await page.getByRole('switch').click();
        await expect(page.locator('html')).toHaveAttribute(
          'data-theme',
          'dark',
        );
      }
      activePid = await app.evaluate(
        ({ app }) =>
          app.getAppMetrics().find((m) => m.name === 'Lure Agent')?.pid,
      );
      expect(activePid).toBeDefined();
    } finally {
      await app.close();
    }
    if (activePid) {
      const id = activePid;
      await expect
        .poll(() => {
          try {
            process.kill(id, 0);
            return true;
          } catch {
            return false;
          }
        })
        .toBe(false);
    }
  }
});

test('首次直接进入模型设置、右侧菜单与兼容网关连接', async () => {
  const dir = temp();
  const received: { url?: string; auth?: string }[] = [];
  const server = createServer((req, res) => {
    received.push({ url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const executablePath = process.env.LURE_BINARY;
  const port = server.address();
  if (!port || typeof port === 'string') throw Error('测试网关未启动');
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
      const menu = page.getByRole('navigation', { name: '设置菜单' });
      const modelSection = page.getByRole('region', { name: '模型设置' });
      await expect(modelSection).toBeVisible();
      await expect(
        menu.getByRole('button', { name: '模型设置' }),
      ).toHaveAttribute('aria-current', 'page');
      const menuBox = await menu.boundingBox();
      const sectionBox = await modelSection.boundingBox();
      expect(
        menuBox && sectionBox && menuBox.x >= sectionBox.x + sectionBox.width,
      ).toBe(true);
      await expect(page.getByRole('switch')).toHaveCount(0);
      await page.getByRole('button', { name: 'OpenAI 兼容模式' }).click();
      await page.getByLabel('名称').fill('测试网关');
      await page
        .getByLabel('Base URL')
        .fill(`http://127.0.0.1:${port.port}/v1`);
      await page.getByLabel('API Key').fill('fixture-only');
      await page.getByLabel('模型 ID（每行一个）').fill('fixture-model');
      await page.getByRole('button', { name: '测试连接' }).click();
      await expect(
        page.getByText('模型目录可访问；尚未发送推理请求。'),
      ).toBeVisible();
      expect(received).toEqual([
        { url: '/v1/models', auth: 'Bearer fixture-only' },
      ]);
      await page.getByRole('button', { name: '稍后配置' }).click();
      await expect(modelSection).toHaveCount(0);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await expect(
        menu.getByRole('button', { name: '通用设置' }),
      ).toHaveAttribute('aria-current', 'page');
      await menu.getByRole('button', { name: '模型设置' }).click();
      await expect(
        page.getByRole('button', { name: 'DeepSeek' }),
      ).toBeVisible();
    } finally {
      await app.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
