import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { temp } from '../fixtures/temp';

test('强制 pi-env：添加项目、搜索与预览文件、引用、终端重连和 SSH 指纹入口', async () => {
  const root = temp(),
    folder = temp();
  writeFileSync(join(folder, 'lure-demo.txt'), '工作区预览');
  const executablePath = process.env.LURE_BINARY;
  const app = await electron.launch({
    executablePath,
    args: [
      ...(executablePath ? [] : ['.']),
      `--user-data-dir=${join(root, 'chromium')}`,
    ],
    env: {
      ...process.env,
      LURE_TEST_ROOT: root,
      NODE_ENV: 'test',
      LURE_LOCAL_PI_ENV: '1',
    },
  });
  try {
    const resources = await app.evaluate(({ app }) =>
      app.isPackaged ? process.resourcesPath : null,
    );
    if (resources) {
      // 跨系统部署也需要目标二进制，尤其是 macOS 包中容易被默认排除的 Windows .exe。
      const source = join('node_modules', '@earendil-works', 'pi-env', 'bin');
      for (const folder of readdirSync(source)) {
        const file = folder.startsWith('pi-env-windows-')
          ? 'pi-env.exe'
          : 'pi-env';
        const binary = join(resources, 'pi-env', folder, file);
        expect(statSync(binary).size, folder).toBeGreaterThan(0);
      }
    }
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '稍后配置' }).click();
    await expect(page.locator('.workspace-page')).toHaveAttribute(
      'data-agent-ready',
      'true',
    );
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      });
    }, folder);
    await page.getByRole('button', { name: '新增项目' }).click();
    const input = page.getByRole('textbox', { name: '消息' });
    await input.fill('看看');
    await page.getByRole('button', { name: '展开右侧栏' }).click();
    await page.getByRole('button', { name: 'lure-demo.txt' }).click();
    const preview = page.getByRole('region', { name: '只读文件预览' });
    await expect(preview).toContainText('工作区预览');
    await preview.getByRole('button', { name: '引用路径' }).click();
    await expect(input).toHaveValue('看看 @"lure-demo.txt" ');
    await expect(input).toBeFocused();
    await page.getByRole('button', { name: '收起右侧栏' }).click();
    await input.fill('检查 @lure-de');
    await expect(
      page.getByRole('option', { name: 'lure-demo.txt' }),
    ).toBeVisible();
    await input.press('Enter');
    await expect(input).toHaveValue(/检查 @"lure-demo.txt"/);
    await page.getByRole('button', { name: 'SSH 机器' }).click();
    await expect(page.getByLabel('主机或 SSH 别名')).toBeVisible();
    await page.keyboard.press('Escape');
    if (process.platform !== 'win32') {
      await page.getByRole('button', { name: '工作区终端' }).click();
      const terminal = page.locator('.xterm');
      await expect(terminal).toBeVisible();
      await expect(page.getByText('关闭面板后终端继续运行')).toBeVisible();
      await page.keyboard.type('echo lure-$((120+3))');
      await page.keyboard.press('Enter');
      await expect(terminal).toContainText('lure-123');
      await page.getByRole('button', { name: '关闭面板' }).click();
      await page.getByRole('button', { name: '工作区终端' }).click();
      await expect(terminal).toContainText('lure-123');
      await page.getByRole('button', { name: '结束终端' }).click();
      await expect(terminal).toHaveCount(0);
    }
  } finally {
    await app.close();
  }
});
