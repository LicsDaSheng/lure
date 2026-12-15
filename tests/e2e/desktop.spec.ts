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
