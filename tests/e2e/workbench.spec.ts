import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { temp } from '../fixtures/temp';

test('混合标签：展开目录、预览及保留、搜索、外部修改、关闭回到原草稿', async () => {
  const root = temp(),
    folder = realpathSync(temp());
  mkdirSync(join(folder, 'src'));
  writeFileSync(join(folder, 'src', 'example.ts'), 'export const x = 10;');
  writeFileSync(join(folder, 'README.md'), '# 本地示例');
  const executablePath = process.env.LURE_BINARY;
  const app = await electron.launch({
    executablePath,
    args: [
      ...(executablePath ? [] : ['.']),
      `--user-data-dir=${join(root, 'chromium')}`,
    ],
    env: { ...process.env, NODE_ENV: 'test', LURE_TEST_ROOT: root },
  });
  try {
    const page = await app.firstWindow();
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, folder);
    await button('稍后配置').click();
    await button('新增项目').click();
    const message = page.getByLabel('消息', { exact: true });
    await message.fill('等我看完文件再发送');
    await button('展开右侧栏').click();
    const tools = page.getByRole('complementary', { name: '工作区工具' });
    await expect(button('src/example.ts')).toHaveCount(0);
    await button('src').click();
    await button('src/example.ts').click();
    const view = page.getByRole('region', { name: '只读文件预览' });
    await expect(view).toContainText('export const x = 10;');
    const keyword = view.locator('.hljs-keyword').first();
    await expect(keyword).toHaveText('export');
    const plain = await view
      .locator('pre')
      .evaluate((el) => getComputedStyle(el).color);
    await expect(keyword).not.toHaveCSS('color', plain);
    await expect(message).toBeHidden();
    const tabs = page.getByRole('tablist', { name: '已打开的标签' });
    await button('README.md').dblclick();
    await expect(view.getByRole('heading', { name: '本地示例' })).toBeVisible();
    await expect(tabs.getByRole('tab')).toHaveCount(2);
    await expect(tabs.getByRole('tab', { name: 'README.md' })).toHaveAttribute(
      'data-preview',
      'false',
    );
    await tools.getByRole('searchbox').fill('example');
    await expect(button('README.md')).toHaveCount(0);
    await button('src/example.ts').click();
    await expect(tabs.getByRole('tab')).toHaveCount(3);
    await button('定位当前文件').click();
    await expect(tools.getByRole('searchbox')).toHaveValue('');
    writeFileSync(join(folder, 'src', 'example.ts'), 'export const x = 42;');
    await expect(view).toContainText('export const x = 42;');
    await page.keyboard.press('ControlOrMeta+w');
    await expect(view).toContainText('本地示例');
    await button('关闭标签：README.md').click();
    await expect(message).toHaveValue('等我看完文件再发送');
    // 通过真实的沙箱 preload 获取 File 路径，而不是浏览器显示的 fakepath。
    await message.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(4, 4),
    );
    const selecting = page.waitForEvent('filechooser');
    await button('添加文件').click();
    const picker = await selecting;
    expect(picker.isMultiple()).toBe(true);
    await picker.setFiles([
      join(folder, 'src', 'example.ts'),
      join(folder, 'README.md'),
    ]);
    await expect(message).toHaveValue(
      '等我看完 @"src/example.ts" @"README.md" 文件再发送',
    );
    await expect(message).toBeFocused();
    await tools.getByRole('tab', { name: '笔记' }).click();
    await button('新建笔记').click();
    await expect(message).toBeVisible();
    await page.getByLabel('资料标题').fill('编辑中');
    await tools.getByRole('tab', { name: '文件' }).click();
    await tools.getByRole('tab', { name: '笔记' }).click();
    await expect(page.getByLabel('资料标题')).toHaveValue('编辑中');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(760, 620),
    );
    await expect(page.locator('.workbench')).toHaveAttribute(
      'data-drawer',
      'true',
    );
    await button('收起右侧栏').click();
    await expect(message).toBeVisible();
  } finally {
    await app.close();
  }
});
