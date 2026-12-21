import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { temp } from '../fixtures/temp';

function launch(dir: string) {
  const executablePath = process.env.LURE_BINARY;
  return electron.launch({
    executablePath,
    args: [
      ...(executablePath ? [] : ['.']),
      `--user-data-dir=${join(dir, 'chromium')}`,
    ],
    env: { ...process.env, NODE_ENV: 'test', LURE_TEST_ROOT: dir },
  });
}

test('项目回答 → 笔记 → 新会话引用 → Agent 修订 → 重开核对', async () => {
  const dir = temp();
  const folder = temp();
  const requests: string[] = [];
  let noteId = '';
  let knowledgeId = '';
  const tools: string[][] = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages, tools: available } = JSON.parse(
      Buffer.concat(chunks).toString(),
    );
    tools.push(
      (available ?? []).map(
        (t: { function: { name: string } }) => t.function.name,
      ),
    );
    requests.push(JSON.stringify(messages));
    const step = messages.filter(
      (m: { role: string }) => m.role === 'tool',
    ).length;
    const tool = knowledgeId
      ? [
          ['knowledge_search', { query: '迁移' }],
          ['knowledge_read', { id: knowledgeId, version: 1 }],
        ][step]
      : noteId &&
        [
          ['notes_search', { query: '发布' }],
          ['notes_read', { id: noteId }],
          [
            'notes_update',
            { id: noteId, version: 1, title: '发布', body: '新正文' },
          ],
        ][step];
    const delta = tool
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `note_${step}`,
              type: 'function',
              function: { name: tool[0], arguments: JSON.stringify(tool[1]) },
            },
          ],
        }
      : {
          role: 'assistant',
          content: knowledgeId
            ? '迁移方案已生成'
            : noteId
              ? '修订完成'
              : '先检查构建产物',
        };
    const event = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: 'test', model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `${event(delta, null)}${event({}, tool ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address();
  if (!port || typeof port === 'string') throw Error();
  const app = await launch(dir);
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
    }, folder);
    const projectId = await page.evaluate(async (baseUrl) => {
      await window.lure.models.save({
        kind: 'openai_compatible',
        baseUrl,
        modelIds: ['fixture'],
        name: '模拟网关',
        apiKey: 'fixture-only',
      });
      const project = await window.lure.projects.open();
      if (!project) throw Error();
      return project.id;
    }, `http://127.0.0.1:${port.port}/v1`);
    await page.addInitScript(() => {
      window.confirm = () => true;
    });
    await page.reload();
    const notesTab = page.getByRole('tab', { name: '笔记' });
    const chatTab = page
      .getByRole('tablist', { name: '已打开的标签' })
      .getByRole('tab', { selected: true });
    const openNotes = async () => {
      if (!(await notesTab.isVisible()))
        await page.getByRole('button', { name: '展开右侧栏' }).click();
      await notesTab.click();
    };
    const selectNote = async () => {
      const back = page.getByRole('button', { name: '返回列表' });
      if (await back.isVisible()) await back.click();
      await page.locator('.library-item').click();
    };
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    const message = page.getByLabel('消息', { exact: true });
    await button('模型').click();
    await button('模拟网关').click();
    await button('fixture').click();
    await page.keyboard.press('Escape');
    await message.fill('如何发布？');
    await button('发送消息').click();
    const tooltip = page.getByRole('tooltip');
    for (const name of ['保存为笔记', '提炼为全局知识', '选取 Markdown']) {
      await button(name).hover();
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText(name);
      await expect(tooltip).toBeInViewport({ ratio: 1 });
    }
    await message.hover();
    await expect(tooltip).toBeHidden();
    await button('保存为笔记').click();
    await expect(notesTab).toHaveAttribute('aria-selected', 'true');
    await expect(message).toBeVisible();
    await page.getByLabel('资料标题').fill('发布');
    await button('保存笔记').click();
    await expect(
      page.getByRole('heading', { name: '发布', exact: true }),
    ).toBeVisible();
    noteId = await page.evaluate(
      async (projectId) =>
        (
          await window.lure.library.run({
            projectId,
            kind: 'note',
            input: { action: 'search', query: '发布', page: 0 },
          })
        ).items[0]?.id ?? '',
      projectId,
    );
    expect(noteId).toBeTruthy();
    await button('收起右侧栏').click();
    await button('新对话').click();
    await message.focus();
    await page.keyboard.press('Control+Shift+n');
    await expect(notesTab).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(message).toBeFocused();
    await message.fill('临时草稿');
    await button('引用资料').click();
    const picker = page.getByRole('dialog', { name: '引用资料' });
    const search = picker.getByLabel('搜索资料');
    await expect(search).toBeFocused();
    await expect(chatTab).toHaveAttribute('aria-selected', 'true');
    const row = picker.getByRole('button', { name: /发布/ });
    await expect(row).toBeVisible();
    const searchPosition = await search.boundingBox();
    await search.fill('构建');
    await search.press('Enter');
    await expect(row).toBeVisible();
    expect(await search.boundingBox()).toEqual(searchPosition);
    await row.click();
    await expect(picker.getByLabel('选取正文范围')).toHaveValue(
      '先检查构建产物',
    );
    await expect(message).toHaveValue('临时草稿');
    await button('添加引用').click();
    await expect(picker).toBeHidden();
    await expect(message).toBeFocused();
    await expect(message).toHaveValue('临时草稿');
    await expect(button('移除引用：发布')).toBeVisible();
    await message.fill('');
    await expect(message).toHaveAttribute('placeholder', /引用的资料/);
    await button('总结要点').click();
    await expect(message).toBeFocused();
    await expect(message).toHaveValue(/请总结引用资料/);
    expect(requests).toHaveLength(1);
    await message.fill('请查找并修订');
    await button('发送消息').click();
    await expect(page.getByText('修订完成', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    expect(requests[1]).toContain('先检查构建产物');
    expect(requests[1]).toContain('v1');
    await page.reload();
    await expect(page.locator('.chat-user-bubble')).toContainText(
      '先检查构建产物',
    );
    await openNotes();
    await selectNote();
    await expect(
      page
        .locator('.library-panel .chat-markdown')
        .getByText('新正文', { exact: true }),
    ).toBeVisible();
    const history = await page.evaluate(
      (projectId) => window.lure.chat.history(projectId),
      projectId,
    );
    expect(history.messages.filter((m) => m.role === 'tool')).toMatchObject([
      { name: 'notes_search', status: 'success' },
      { name: 'notes_read', status: 'success' },
      { name: 'notes_update', status: 'success' },
    ]);
    await button('核对来源').click();
    await button('跳转来源会话').click();
    await expect(page.locator('.chat-user-bubble')).toHaveText('如何发布？');
    await expect(page.locator('.chat-answer[data-source]')).toBeInViewport();
    const paragraph = page.locator('.chat-answer .chat-markdown p');
    await paragraph.evaluate((el) => {
      const range = document.createRange();
      if (!el.firstChild) throw Error('无正文');
      range.setStart(el.firstChild, 3);
      range.setEnd(el.firstChild, 5);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await button('保存为笔记').click();
    await expect(page.getByLabel('Markdown 正文')).toHaveValue('构建');
    await button('放弃草稿').click();
    // Stale selections must not reach the provider, or destroy either draft.
    await selectNote();
    await page.getByText('引用到对话', { exact: true }).click();
    await button('添加引用').click();
    await expect(message).toBeFocused();
    await message.fill('保留这条草稿');
    await openNotes();
    await button('编辑').click();
    const editor = page.getByLabel('Markdown 正文');
    await editor.fill('用户的修改');
    await page.evaluate(
      ({ projectId, id }) =>
        window.lure.library.run({
          projectId,
          kind: 'note',
          input: {
            action: 'save',
            base: { id, version: 2 },
            title: '发布',
            body: '其他会话的新版本',
            operation: crypto.randomUUID(),
          },
        }),
      { projectId, id: noteId },
    );
    await button('保存笔记').click();
    await expect(page.getByText(/版本冲突/)).toBeVisible();
    await expect(editor).toHaveValue('用户的修改');
    await button('收起右侧栏').click();
    const before = requests.length;
    await button('发送消息').click();
    await expect(page.getByText(/引用已变更或不可用/)).toBeVisible();
    await expect(message).toHaveValue('保留这条草稿');
    expect(requests).toHaveLength(before);
    await openNotes();
    await expect(editor).toHaveValue('用户的修改');
    await button('放弃草稿').click();
    await page.getByText('更多操作').click();
    await page
      .locator('.library-panel')
      .getByRole('button', { name: '提炼为全局知识' })
      .click();
    await page.getByText('模型辅助提炼', { exact: true }).click();
    await expect(button('同意发送以上正文')).toBeVisible();
    await button('取消发布').click();
    expect(requests).toHaveLength(before);
    expect(tools[0]).toContain('knowledge_search');
    knowledgeId = await page.evaluate(
      async ({ projectId, noteId }) =>
        (
          await window.lure.library.run({
            projectId,
            kind: 'knowledge',
            input: {
              action: 'publish',
              approved: true,
              operation: crypto.randomUUID(),
              title: '迁移前检查',
              abstract: '验证恢复策略',
              applicability: '仅生产数据库',
              body: '部署前留存离线快照',
              source: { id: noteId, version: 3 },
            },
          })
        ).items[0]?.id ?? '',
      { projectId, noteId },
    );
    expect(knowledgeId).toBeTruthy();
    await button('全局知识').click();
    await expect(
      page.locator('.library-panel').getByRole('switch'),
    ).toHaveCount(0);
    await button('返回对话').click();
    await button('新对话').click();
    await message.fill('生产数据库升级前要做什么？');
    await button('发送消息').click();
    await expect(page.getByText('迁移方案已生成', { exact: true })).toBeVisible(
      { timeout: 10000 },
    );
    expect(
      tools[before]?.filter((name) => name.startsWith('knowledge_')).sort(),
    ).toEqual(['knowledge_read', 'knowledge_search']);
    expect(requests[before]).not.toMatch(
      /迁移前检查|验证恢复策略|仅生产数据库|部署前留存离线快照/,
    );
    expect(requests[before + 1]).toContain('仅生产数据库');
    expect(requests[before + 1]).toContain('验证恢复策略');
    expect(requests[before + 1]).not.toContain('部署前留存离线快照');
    expect(requests[before + 2]).toContain('部署前留存离线快照');
    expect(requests.slice(before).join('')).not.toContain(noteId);
    await button('设置').click();
    const toggle = page.getByRole('switch', { name: 'Agent 检索全局知识' });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await button('返回工作区').click();
    await page.evaluate(
      ({ projectId, id }) =>
        window.lure.library.run({
          projectId,
          kind: 'knowledge',
          input: { action: 'remove', id, version: 1 },
        }),
      { projectId, id: knowledgeId },
    );
    await page.reload();
    const log = await page.evaluate(
      (id) => window.lure.chat.history(id),
      projectId,
    );
    expect(log.messages.filter((m) => m.role === 'tool')).toMatchObject([
      { name: 'knowledge_search', status: 'success' },
      {
        name: 'knowledge_read',
        status: 'success',
        text: expect.stringContaining('迁移前检查'),
        preview: expect.stringContaining('部署前留存离线快照'),
      },
    ]);
  } finally {
    await app.close();
    server.close();
  }
  // Full restart without the fixture gateway. The original answer must survive both edits.
  const restarted = await launch(dir);
  try {
    const page = await restarted.firstWindow();
    const revisions = await page.evaluate(async (id) => {
      const project = (await window.lure.projects.list())[0];
      if (!project) throw Error('项目不存在');
      return window.lure.library.run({
        projectId: project.id,
        kind: 'note',
        input: { action: 'history', id, page: 0 },
      });
    }, noteId);
    expect(revisions.total).toBe(3);
    expect(revisions.items.at(-1)).toMatchObject({
      version: 1,
      title: '发布',
      body: '先检查构建产物',
      author: 'user',
      source: { sessionId: expect.any(String), messageId: expect.any(String) },
    });
    expect(revisions.items[0]?.source).toEqual(revisions.items.at(-1)?.source);
  } finally {
    await restarted.close();
  }
});

test('离线草稿隔离、导出与回收、全局审核和拒绝建议', async () => {
  const dir = temp(),
    folder = temp(),
    other = temp(),
    file = join(dir, 'note.md');
  const app = await launch(dir);
  try {
    const page = await app.firstWindow();
    const notesTab = page.getByRole('tab', { name: '笔记' });
    const chatTab = page
      .getByRole('tablist', { name: '已打开的标签' })
      .getByRole('tab', { selected: true });
    const openNotes = async () => {
      if (!(await notesTab.isVisible()))
        await page.getByRole('button', { name: '展开右侧栏' }).click();
      await notesTab.click();
    };
    const selectNote = async () => {
      const back = page.getByRole('button', { name: '返回列表' });
      if (await back.isVisible()) await back.click();
      await page.locator('.library-item').click();
    };
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await app.evaluate(
      ({ dialog }, { folder, other, file }) => {
        const folders = [folder, other];
        let cancel = true;
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [folders.shift() ?? folder],
        });
        dialog.showSaveDialog = async () => {
          const canceled = cancel;
          cancel = false;
          return { canceled, filePath: canceled ? '' : file };
        };
      },
      { folder, other, file },
    );
    await page.evaluate(() => {
      window.confirm = () => true;
    });
    await button('稍后配置').click();
    await button('新增项目').click();
    await expect(chatTab).toHaveText('新对话');
    await button('展开右侧栏').click();
    const panels = page.getByRole('tablist', { name: '工具面板' });
    await expect(panels.getByRole('tab')).toHaveText(['文件', '轨迹', '笔记']);
    await expect(chatTab).toHaveAttribute('aria-selected', 'true');
    await panels.getByRole('tab', { name: '文件' }).press('ArrowLeft');
    await expect(notesTab).toBeFocused();
    await button('新建笔记').click();
    const title = page.getByLabel('资料标题'),
      body = page.getByLabel('Markdown 正文');
    await title.fill('客户 X');
    await body.fill('/private/companyX');
    await button('全局知识').click();
    await expect(page.getByRole('heading', { name: '全局知识' })).toBeVisible();
    await expect(page.getByRole('tablist')).toBeHidden();
    await button('新建知识').click();
    await title.fill('独立的知识候选');
    await button('项目笔记').click();
    await expect(body).toHaveValue('/private/companyX');
    await button('全局知识').click();
    await expect(title).toHaveValue('独立的知识候选');
    await button('取消发布').click();
    await button('新对话').click();
    await expect(chatTab).toHaveAttribute('aria-selected', 'true');
    await expect(body).toBeHidden();
    await openNotes();
    await expect(body).toHaveValue('/private/companyX');
    await button('新增项目').click();
    await openNotes();
    await expect(page.getByText('还没有笔记')).toBeVisible();
    await expect(title).toHaveCount(0);
    const switchProject = async (path: string) => {
      await page
        .locator('.workspace-project-row')
        .filter({ has: page.getByTitle(realpathSync(path), { exact: true }) })
        .getByRole('button', { name: '新建对话' })
        .click();
      await notesTab.click();
    };
    await switchProject(folder);
    await expect(body).toHaveValue('/private/companyX');
    await page.reload();
    await page.evaluate(() => {
      window.confirm = () => true;
    });
    await button('稍后配置').click();
    await switchProject(folder);
    await expect(body).toHaveValue('/private/companyX');
    await button('保存笔记').click();
    await page.getByText('更多操作').click();
    await button('导出 Markdown').click();
    await expect(page.getByText('已取消导出')).toBeVisible();
    await button('导出 Markdown').click();
    await expect(page.getByText('已导出 Markdown')).toBeVisible();
    expect(readFileSync(file, 'utf-8')).toContain('/private/companyX');
    await button('提炼为全局知识').click();
    await button('取消发布').click();
    await expect(page.getByText('暂无全局知识')).toBeVisible();
    await button('项目笔记').click();
    await selectNote();
    await page.getByText('更多操作').click();
    await button('提炼为全局知识').click();
    await title.fill('构建建议');
    await body.fill('先检查依赖');
    await page.getByLabel('知识摘要').fill('独立环境准备');
    await page.getByLabel('适用条件').fill('新工作树');
    await button('审核并确认发布').click();
    await expect(button('标记失效')).toBeVisible();
    await button('项目笔记').click();
    await selectNote();
    await page.getByText('更多操作').click();
    await button('删除').click();
    await expect(page.getByText('还没有笔记')).toBeVisible();
    await button('全局知识').click();
    await selectNote();
    await button('核对来源').click();
    await expect(page.getByText('来源不可用')).toBeVisible();
    await button('项目笔记').click();
    await button('回收站').click();
    await selectNote();
    await button('恢复笔记').click();
    await expect(button('编辑')).toBeVisible();
    await switchProject(other);
    await expect(page.getByText('还没有笔记')).toBeVisible();
    await button('全局知识').click();
    await selectNote();
    await expect(page.getByText('来源仅原项目可核对')).toBeVisible();
    await expect(page.locator('.library-panel')).toContainText('独立环境准备');
    await expect(page.locator('.library-panel')).not.toContainText('companyX');
    await button('返回对话').click();
    const message = page.getByLabel('消息', { exact: true });
    await message.fill('构建');
    const match = button('查看 1 条相关知识');
    await expect(match).toBeVisible();
    await expect(message).toBeFocused();
    await match.click();
    const picker = page.getByRole('dialog', { name: '引用资料' });
    await expect(picker).toContainText('匹配：构建');
    await expect(picker).toContainText('适用：新工作树');
    await button('关闭资料选择').click();
    await expect(message).toHaveValue('构建');
    await expect(page.locator('.reference-chip')).toHaveCount(0);
    await match.click();
    await picker.getByRole('button', { name: /构建建议/ }).click();
    await expect(picker.getByLabel('选取正文范围')).toHaveValue('先检查依赖');
    await button('添加引用').click();
    await expect(message).toBeFocused();
    await expect(message).toHaveValue('构建');
    await expect(match).toBeHidden();
    await page.setViewportSize({ width: 480, height: 480 });
    await expect(button('发送消息')).toBeInViewport({ ratio: 1 });
    await page.getByTitle('查看全局知识：构建建议').click();
    await expect(picker).toContainText('先检查依赖');
    await page.keyboard.press('Escape');
    await button('移除引用：构建建议').click();
    await expect(message).toHaveValue('构建');
    await expect(page.locator('.reference-chip')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
