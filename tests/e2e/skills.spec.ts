import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { temp } from '../fixtures/temp';

test('Skills：本机与项目目录、手动选择、校验失败恢复草稿、发送与重开', async () => {
  const home = temp();
  const project = temp();
  function skill(root: string, name: string, body: string, manual = false) {
    const folder = join(root, 'skills', name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'SKILL.md'),
      `---\ndescription: ${name} 的步骤\ndisable-model-invocation: ${manual}\n---\n${body}`,
    );
  }
  const projectConfig = join(project, '.lure');
  skill(join(home, '.lure'), 'review', '隐藏的自动技能正文');
  skill(join(home, '.codex'), 'debug', '隐藏的 Codex 技能正文');
  skill(projectConfig, 'check-build', '手动技能的初始正文', true);
  const calls: { role: string; content: string }[][] = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString()).messages);
    const choice = {
      index: 0,
      delta: { role: 'assistant', content: '测试网关已收到' },
      finish_reason: 'stop',
    };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({ id: 'test', model: 'fixture', choices: [choice] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('无法启动测试网关');
  const executablePath = process.env.LURE_BINARY;
  const app = await electron.launch({
    executablePath,
    args: [
      ...(executablePath ? [] : ['.']),
      `--user-data-dir=${join(home, 'chromium')}`,
    ],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LURE_TEST_ROOT: home,
      LURE_LOCAL_PI_ENV: '1',
    },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      });
    }, project);
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('OpenAI 兼容接口').click();
    await page.getByLabel('名称').fill('技能测试');
    await page
      .getByLabel('Base URL')
      .fill(`http://127.0.0.1:${address.port}/v1`);
    await button('手动添加模型').click();
    await page.getByLabel('模型 ID（每行一个）').fill('fixture');
    await button('保存并启用').click();
    await expect(button('fixture 的更多操作')).toBeVisible();
    await page
      .getByRole('searchbox', { name: '搜索设置' })
      .fill('~/.codex/skills');
    await button('Skills').click();
    const list = page.getByRole('list', { name: '技能列表' });
    await expect(list).toContainText('review 的步骤');
    await expect(list).toContainText('debug 的步骤');
    await button('返回工作区').click();
    await button('新增项目').click();
    const input = page.getByRole('textbox', { name: '消息' });
    await expect(input).toBeVisible();
    await button('设置').click();
    await button('Skills').click();
    await expect(list).not.toContainText('check-build');
    await page.getByRole('combobox', { name: '项目技能' }).selectOption('true');
    await expect(list).toContainText('check-build');
    await expect(list).toContainText('仅手动');
    await button('返回工作区').click();
    await button('模型').click();
    await button('技能测试').click();
    await button('fixture').click();
    await page.keyboard.press('Escape');
    async function pick() {
      await input.fill('@check');
      // 同名目录也会作为普通文件候选，不能依赖文件索引和技能列表的返回先后。
      await page.getByRole('option', { name: /^check-build · 仅手动/ }).click();
      await expect(input).toHaveValue('');
      await expect(button('移除 Skill：check-build')).toBeVisible();
    }
    await pick();
    skill(projectConfig, 'check-build', '更新后的手动技能正文', true);
    await button('发送消息').click();
    await expect(page.getByText(/Skill 已变更或失效/)).toBeVisible();
    expect(calls).toHaveLength(0);
    await button('移除 Skill：check-build').click();
    await pick();
    await button('发送消息').click();
    await expect(
      page.getByText('测试网关已收到', { exact: true }),
    ).toBeVisible();
    expect(calls).toHaveLength(1);
    const system = calls[0]
      ?.filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('');
    expect(system).toContain('review 的步骤');
    expect(system).toContain('debug 的步骤');
    expect(system).not.toContain('隐藏的自动技能正文');
    expect(system).not.toContain('隐藏的 Codex 技能正文');
    expect(system).not.toContain('check-build');
    expect(calls[0]?.find((m) => m.role === 'user')?.content).toContain(
      '更新后的手动技能正文',
    );
    await page.reload();
    await expect(page.locator('.message-skill')).toContainText(
      'check-build · 项目',
    );
    await expect(page.locator('body')).not.toContainText(
      '更新后的手动技能正文',
    );
  } finally {
    await app.close();
    server.close();
  }
});
