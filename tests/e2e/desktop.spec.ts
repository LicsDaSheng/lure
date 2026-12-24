import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import {
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from '@playwright/test';
import { imagePart, pasteImage } from '../fixtures/image';
import { temp } from '../fixtures/temp';

// 用根元素的令牌解析浏览器实际颜色，避免工作区局部覆盖和硬编码色值。
function themeColor(page: Page, token: string) {
  return page.evaluate((name) => {
    const root = document.documentElement;
    const color = getComputedStyle(root).getPropertyValue(name).trim();
    if (!CSS.supports('color', color)) throw Error(`无效的主题颜色 ${name}`);
    const probe = document.createElement('span');
    probe.style.color = color;
    root.append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, token);
}

async function expectColor(target: Locator, property: string, token: string) {
  await expect(target).toHaveCSS(
    property,
    await themeColor(target.page(), token),
  );
}

async function expectTitleMarquee(button: Locator) {
  const label = button.locator('.session-label');
  await expect(label).toHaveCSS('text-overflow', 'ellipsis');
  await button.hover();
  await expect(label).toHaveCSS('text-overflow', 'clip');
  // 直接定位到动画末端，验证最后一个字恰好可见，不依赖实际播放时长。
  const gap = await label.evaluate((el) => {
    const text = el.firstElementChild;
    const animation = text?.getAnimations()[0];
    if (!text || !animation?.effect) throw Error('对话标题未滚动');
    const { delay = 0, duration } = animation.effect.getComputedTiming();
    animation.pause();
    animation.currentTime = delay + Number(duration);
    return (
      text.getBoundingClientRect().right - el.getBoundingClientRect().right
    );
  });
  expect(Math.abs(gap)).toBeLessThan(1);
  await button.page().mouse.move(600, 100);
  await expect(label).toHaveCSS('text-overflow', 'ellipsis');
  await expect(label.locator('span')).toHaveCSS('transform', 'none');
}

async function enableDarkTheme(page: Page) {
  await page.getByRole('switch', { name: '深色模式' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
}

test('沙箱、离线 Agent、主题与对话详细程度持久化、正常退出', async () => {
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
      const current = page.getByRole('button', {
        name: '模型设置',
        exact: true,
      });
      await expectColor(current, 'background-color', '--settings-selected');
      await expectColor(current, 'color', '--heading');
      expect(
        await page.evaluate(() => [
          typeof Reflect.get(window, 'require'),
          typeof Reflect.get(window, 'process'),
        ]),
      ).toEqual(['undefined', 'undefined']);
      await page.getByRole('button', { name: '稍后配置' }).click();
      await expect(page.getByRole('main')).toHaveAttribute(
        'data-agent-ready',
        'true',
        {
          timeout: 15000,
        },
      );
      const workspace = page.getByRole('main');
      const version = await app.evaluate(({ app }) => app.getVersion());
      const label = workspace.getByText(`v${version}`, { exact: true });
      await expect(label).toBeVisible();
      await expectColor(label, 'color', '--subtle-foreground');
      await expectColor(workspace, 'background-color', '--sidebar');
      await expectColor(workspace, 'color', '--foreground');
      await expectColor(
        page.getByRole('region', { name: '对话区' }),
        'background-color',
        '--content',
      );
      const pid = await app.evaluate(
        ({ app }) =>
          app.getAppMetrics().find((m) => m.name === 'Lure Agent')?.pid,
      );
      expect(pid).toBeDefined();
      if (initial === 'light' && pid) {
        process.kill(pid, 'SIGKILL');
        await expect(page.getByText('连接中断')).toBeVisible();
        await page.getByRole('button', { name: '重试' }).click();
        await expect(page.getByRole('main')).toHaveAttribute(
          'data-agent-ready',
          'true',
          {
            timeout: 15000,
          },
        );
        await page.getByRole('button', { name: '设置', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: '通用设置' }),
        ).toBeVisible();
        const detail = page.getByRole('combobox', { name: '对话详细程度' });
        await expect(detail).toHaveValue('1');
        await detail.selectOption('4');
        await expect(detail).toHaveValue('4');
        const knowledge = page.getByRole('switch', {
          name: 'Agent 检索全局知识',
        });
        await expect(knowledge).toBeChecked();
        await knowledge.click();
        await expect(knowledge).not.toBeChecked();
        await enableDarkTheme(page);
      } else {
        await page.getByRole('button', { name: '设置', exact: true }).click();
        await expect(
          page.getByRole('combobox', { name: '对话详细程度' }),
        ).toHaveValue('4');
        await expect(
          page.getByRole('switch', { name: 'Agent 检索全局知识' }),
        ).not.toBeChecked();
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

test('首次直接进入模型设置、左侧菜单与兼容网关连接', async () => {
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
      expect(menuBox).toMatchObject({ x: 0, y: 0 });
      expect(
        menuBox && sectionBox && menuBox.x + menuBox.width <= sectionBox.x,
      ).toBe(true);
      await expect(page.getByRole('switch')).toHaveCount(0);
      await page.getByRole('button', { name: 'OpenAI 兼容接口' }).click();
      await page.getByLabel('名称').fill('测试网关');
      await page
        .getByLabel('Base URL')
        .fill(`http://127.0.0.1:${port.port}/v1`);
      await page.getByLabel('API Key').fill('fixture-only');
      await page.getByRole('button', { name: '获取模型列表' }).click();
      await expect(page.getByText(/已获取 1 个模型/)).toBeVisible();
      await expect(page.getByLabel('fixture-model')).toBeVisible();
      expect(received).toEqual([
        { url: '/v1/models', auth: 'Bearer fixture-only' },
      ]);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '放弃修改' }).click();
      await page.getByRole('button', { name: '稍后配置' }).click();
      await expect(modelSection).toHaveCount(0);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await expect(
        menu.getByRole('button', { name: '通用设置' }),
      ).toHaveAttribute('aria-current', 'page');
      await page.setViewportSize({ width: 480, height: 480 });
      await page.getByRole('switch', { name: '启用网络代理' }).click();
      const save = page.getByRole('button', { name: '保存代理设置' });
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect(
        menu.getByRole('button', { name: '返回工作区' }),
      ).toBeInViewport({ ratio: 1 });
      expect(
        await page
          .locator('.settings-content')
          .evaluate(
            (el) => el.scrollTop > 0 && el.scrollWidth === el.clientWidth,
          ),
      ).toBe(true);
      await menu.getByRole('button', { name: '模型设置' }).click();
      await expect(
        page.getByRole('heading', { name: '模型设置' }),
      ).toBeInViewport({ ratio: 1 });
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

test('左侧项目栏底部显示设置，对话区在右侧，重启保留项目', async () => {
  const dir = temp();
  const folder = temp();
  const projectName = basename(folder);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder });
  git('init', '-q', '-b', 'feature/status');
  git('remote', 'add', 'origin', 'git@example.com:team/test-repo.git');
  writeFileSync(join(folder, 'file.txt'), 'new');
  git('add', 'file.txt');
  writeFileSync(join(folder, 'file.txt'), 'changed');
  const executablePath = process.env.LURE_BINARY;
  for (const initial of [true, false]) {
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
      await page.getByRole('button', { name: '稍后配置' }).click();
      const conversation = page.getByRole('region', { name: '对话区' });
      const projects = page.getByRole('complementary', { name: '项目列表' });
      const settings = projects.getByRole('button', { name: '设置' });
      await expect(settings).toBeVisible();
      const [settingsBox, conversationBox, projectsBox] = await Promise.all([
        settings.boundingBox(),
        conversation.boundingBox(),
        projects.boundingBox(),
      ]);
      expect(
        projectsBox &&
          settingsBox &&
          settingsBox.y + settingsBox.height >=
            projectsBox.y + projectsBox.height - 24,
      ).toBe(true);
      expect(
        conversationBox &&
          projectsBox &&
          conversationBox.x >= projectsBox.x + projectsBox.width,
      ).toBe(true);
      expect(projectsBox?.y).toBe(0);
      expect(conversationBox?.y).toBe(0);
      if (initial) {
        await app.evaluate(({ dialog }, directory) => {
          dialog.showOpenDialog = async () => ({
            canceled: false,
            filePaths: [directory],
          });
        }, folder);
        await projects.getByRole('button', { name: '新增项目' }).click();
      }
      await expect(
        projects.getByRole('button', { name: new RegExp(projectName) }),
      ).toHaveAttribute('aria-current', 'true');
      await expect(
        conversation.getByRole('heading', { name: projectName }),
      ).toBeVisible();
      const input = page.getByRole('textbox', { name: '消息' });
      await expect(input).toBeVisible();
      if (!initial) {
        await settings.click();
        await enableDarkTheme(page);
        await page.getByRole('button', { name: '返回工作区' }).click();
      }
      await input.focus();
      await expect(input).toBeFocused();
      const composer = conversation.locator('.chat-composer');
      await expectColor(composer, 'background-color', '--input');
      await expectColor(composer, 'border-color', '--ring');
      const send = page.getByRole('button', { name: '发送消息' });
      await expect(send).toBeDisabled();
      await expectColor(send, 'background-color', '--disabled');
      await expectColor(send, 'color', '--disabled-foreground');
      const status = conversation.getByRole('region', {
        name: '项目与 Git 状态',
      });
      for (const text of [projectName, 'feature/status', '1 个文件']) {
        await expect(status.getByText(text, { exact: true })).toBeVisible();
      }
      await expect(
        status.getByTitle(/test-repo.*修改 1.*新增 1.*已暂存 1.*未暂存 1/),
      ).toBeVisible();
      await page.getByRole('button', { name: '收起侧栏' }).click();
      await expect(projects).toBeHidden();
      await expect(input).toBeVisible();
      const expand = page.getByRole('button', { name: '展开侧栏' });
      // Playwright 的点击绕过了 Electron 原生窗口拖拽区，需额外检查按钮下方的元素。
      const overlapsDragRegion = await expand.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return document
          .elementsFromPoint(x + width / 2, y + height / 2)
          .some(
            (el) =>
              getComputedStyle(el).getPropertyValue('app-region') === 'drag',
          );
      });
      expect(overlapsDragRegion).toBe(false);
      await expand.click();
      await expect(projects).toBeVisible();
      const resize = projects.getByRole('button', { name: '调整侧栏宽度' });
      await resize.hover();
      await page.mouse.down();
      await page.mouse.move(335, 270, { steps: 5 });
      await page.mouse.up();
      await expect(projects).toHaveCSS('width', '335px');
      await resize.dblclick();
      await expect(projects).toHaveCSS('width', '280px');
      for (const [width, height] of [
        [1440, 900],
        [1238, 884],
        [480, 480],
      ] as const) {
        await page.setViewportSize({ width, height });
        const log = page.getByRole('log', { name: '对话消息' });
        await expect(send).toBeInViewport({ ratio: 1 });
        await expect(settings).toBeInViewport({ ratio: 1 });
        await expect(status).toBeInViewport({ ratio: 1 });
        const bar = await status.boundingBox();
        const editor = await input.boundingBox();
        expect(bar && editor && bar.y + bar.height < editor.y).toBe(true);
        const timeline = await log.boundingBox();
        if (width >= 1238) {
          expect((await projects.boundingBox())?.width).toBe(280);
          expect(timeline?.width).toBe(736);
          expect(timeline?.x).toBe(280 + (width - 280 - 736) / 2);
          expect(editor?.width).toBe(734);
        } else {
          expect(editor?.width).toBeGreaterThan(240);
        }
        expect(Math.abs((editor?.x ?? 0) - (timeline?.x ?? 0))).toBeLessThan(3);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(width);
      }
      if (!initial) {
        const other = temp();
        await app.evaluate(({ dialog }, directory) => {
          dialog.showOpenDialog = async () => ({
            canceled: false,
            filePaths: [directory],
          });
        }, other);
        const picker = page.getByRole('dialog', { name: '选择项目' });
        const trigger = conversation.getByRole('button', {
          name: /切换项目：/,
        });
        await input.fill('原项目草稿');
        await trigger.click();
        await expect(picker).toBeInViewport({ ratio: 1 });
        await picker.getByRole('button', { name: '新建项目' }).click();
        await expect(trigger).toHaveText(basename(other));
        await expect(input).toBeFocused();
        await expect(input).toHaveValue('');
        await input.fill('另一个草稿');
        await page.setViewportSize({ width: 1238, height: 884 });
        await trigger.click();
        const filter = picker.getByRole('searchbox', { name: '搜索项目' });
        await expect(filter).toBeFocused();
        await expect(picker.getByRole('button', { pressed: true })).toHaveText(
          basename(other),
        );
        await filter.fill('无匹配项目');
        await expect(picker.getByText('没有匹配的项目')).toBeVisible();
        await filter.fill(projectName);
        await filter.press('Enter');
        await expect(trigger).toHaveText(projectName);
        await expect(input).toHaveValue('原项目草稿');
        await trigger.click();
        await expect(filter).toHaveValue('');
        await picker.getByRole('button', { name: basename(other) }).click();
        await expect(input).toHaveValue('另一个草稿');
        await trigger.click();
        await expect(filter).toBeFocused();
        await filter.press('ArrowDown');
        await expect(picker.getByRole('button').first()).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(picker).toBeHidden();
        expect(await page.evaluate(() => window.lure.chat.list())).toHaveLength(
          0,
        );
      }
    } finally {
      await app.close();
    }
  }
});

test('兼容网关端到端：输入、切换模型与思考强度、消息流、默认文件和命令操作和重开历史', async () => {
  const dir = temp();
  const project = temp();
  // 两次普通问答，随后读写文件、执行成功和失败命令，最后再请求回答。
  const toolSteps = 6;
  const afterFiles = 2 + toolSteps + 1;
  const received: {
    model: string;
    reasoning_effort?: string;
    messages: { role: string; content: unknown }[];
  }[] = [];
  let complete = () => {};
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'chat-a' }, { id: 'chat-b' }] }));
      return;
    }
    if (
      req.url !== '/v1/chat/completions' ||
      req.headers.authorization !== 'Bearer fixture-chat'
    ) {
      res.writeHead(400);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    received.push(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const messages: { role: string }[] = body.messages;
    const step = messages.filter((m) => m.role === 'tool').length;
    if (
      body.tools?.length &&
      step < toolSteps &&
      JSON.stringify(messages.findLast((m) => m.role === 'user')).includes(
        '请写入',
      )
    ) {
      const delta = {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'write_1',
            type: 'function',
            function: {
              name: 'write',
              arguments: JSON.stringify({
                path: 'note.txt',
                content: '项目内写入',
              }),
            },
          },
          {
            index: 0,
            id: 'read_1',
            type: 'function',
            function: {
              name: 'read',
              arguments: JSON.stringify({ path: 'note.txt' }),
            },
          },
          {
            index: 0,
            id: 'edit_1',
            type: 'function',
            function: {
              name: 'edit',
              arguments: JSON.stringify({
                path: 'note.txt',
                edits: [
                  {
                    oldText: '项目内写入',
                    newText: Array.from(
                      { length: 510 },
                      (_, i) => `修改后的第 ${i + 1} 行`,
                    ).join('\n'),
                  },
                ],
              }),
            },
          },
          {
            index: 0,
            id: 'bash_1',
            type: 'function',
            function: {
              name: 'bash',
              arguments: JSON.stringify({
                command: 'test "$0" = /bin/sh && wc -c < note.txt',
              }),
            },
          },
          {
            index: 0,
            id: 'bash_2',
            type: 'function',
            function: {
              name: 'bash',
              arguments: JSON.stringify({
                command: 'printf diagnostic >&2; exit 7',
              }),
            },
          },
          {
            index: 0,
            id: 'script_1',
            type: 'function',
            function: {
              name: 'codemode',
              arguments: JSON.stringify({
                code: `const textFile=await tools.read({path:'note.txt'}); text(textFile.includes('510')?'脚本验证成功':'数据异常');`,
              }),
            },
          },
        ].slice(step, step + 1),
      };
      const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ id: 'files', model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.end(
        `${chunk(delta, null)}${chunk({}, 'tool_calls')}data: [DONE]\n\n`,
      );
      return;
    }
    const event = (content: string, stop: boolean) =>
      `data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', model: body.model, created: 1, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: stop ? 'stop' : null }] })}\n\n`;
    res.write(
      event(
        received.length === afterFiles + 3 ? '恢复输出' : `来自 ${body.model}`,
        false,
      ),
    );
    const extra = received.length === 1 ? '\n\n长对话内容'.repeat(60) : '';
    complete = () =>
      res.end(`${event(` 的回答${extra}`, true)}data: [DONE]\n\n`);
    if (received.length > 1 && received.length <= afterFiles) complete();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('未启动测试网关');
  try {
    const executablePath = process.env.LURE_BINARY;
    const app = await electron.launch({
      executablePath,
      args: [
        ...(executablePath ? [] : ['.']),
        `--user-data-dir=${join(dir, 'chromium')}`,
      ],
      env: {
        ...process.env,
        SHELL: '/bin/sh',
        NODE_ENV: 'test',
        LURE_TEST_ROOT: dir,
      },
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
      }, project);
      await page.getByRole('button', { name: 'OpenAI 兼容接口' }).click();
      await page.getByLabel('名称').fill('测试服务');
      await page
        .getByLabel('Base URL')
        .fill(`http://127.0.0.1:${address.port}/v1`);
      await page.getByLabel('API Key').fill('fixture-chat');
      await page.getByRole('button', { name: '手动添加模型' }).click();
      await page.getByLabel('模型 ID（每行一个）').fill('chat-a\nchat-b');
      await page.getByRole('button', { name: '保存并启用' }).click();
      await page.getByRole('button', { name: 'chat-b 的更多操作' }).click();
      const vision = page.getByRole('combobox', { name: '图片输入 chat-b' });
      await expect(vision).toHaveValue('auto');
      await vision.selectOption({ label: '开启' });
      await expect(vision).toHaveValue('true');
      await expect(page.getByText('视觉', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '通用设置' }).click();
      const detail = page.getByRole('combobox', { name: '对话详细程度' });
      await expect(detail).toHaveValue('1');
      await detail.selectOption('2');
      await expect(detail).toHaveValue('2');
      await enableDarkTheme(page);
      await page.getByRole('button', { name: '返回工作区' }).click();
      await page.getByRole('button', { name: '新增项目' }).click();
      const input = page.getByRole('textbox', { name: '消息' });
      const models = page.getByRole('button', { name: '模型', exact: true });
      const picker = page.getByRole('dialog', { name: '选择模型' });
      const option = (name: string) =>
        picker.getByRole('button', { name, exact: true });
      await models.click();
      await option('测试服务').click();
      await option('chat-a').click();
      await expect(models).toHaveText('测试服务 · chat-a · 中');
      await option('低').click();
      await expect(picker).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      await input.fill('第一问');
      await pasteImage(input);
      await expect(page.getByText(/当前模型未开启图片输入/)).toBeVisible();
      await expect(
        page.getByRole('button', { name: '发送消息' }),
      ).toBeDisabled();
      await page.getByRole('button', { name: '预览图片 1' }).click();
      await expect(page.getByRole('dialog', { name: '图片 1' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: '图片 1' })).toBeHidden();
      await page.getByRole('button', { name: '移除图片 1' }).click();
      await expect(input).toHaveValue('第一问');
      await input.press('End');
      await input.press('Shift+Enter');
      await input.pressSequentially('more');
      await input.press('Enter');
      await expect(page.getByText('来自 chat-a', { exact: true })).toBeVisible({
        timeout: 10000,
      });
      await expect(
        page.getByRole('button', { name: '停止生成' }),
      ).toBeVisible();
      complete();
      await expect(
        page.getByText('来自 chat-a 的回答', { exact: true }),
      ).toBeVisible();
      await models.click();
      await expect(option('低')).toHaveAttribute('aria-pressed', 'true');
      await option('chat-b').click();
      await expect(models).toHaveText('测试服务 · chat-b · 中');
      await option('高').click();
      await input.click();
      await expect(picker).toBeHidden();
      await input.fill('第二问');
      await pasteImage(input);
      await expect(
        page.getByRole('button', { name: '预览图片 1' }),
      ).toBeVisible();
      await page.getByRole('button', { name: '发送消息' }).click();
      await expect(
        page.getByText('来自 chat-b 的回答', { exact: true }),
      ).toBeInViewport({ ratio: 1 });
      // 长对话只在消息区内滚动，滑到底后不能把整个工作区带出视口。
      await expect(page.getByText('来自 chat-a 的回答')).not.toBeInViewport();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollHeight - innerHeight,
        ),
      ).toBe(0);
      await expect(input).toBeInViewport({ ratio: 1 });
      expect(
        received.map((item) => [item.model, item.reasoning_effort]),
      ).toEqual([
        ['chat-a', 'low'],
        ['chat-b', 'high'],
      ]);
      expect(received[1]?.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: 'user', content: '第一问\nmore' }),
          expect.objectContaining({
            role: 'user',
            content: [{ type: 'text', text: '第二问' }, imagePart],
          }),
        ]),
      );
      await page.reload();
      await expect(
        page.getByText('来自 chat-b 的回答', { exact: true }),
      ).toBeVisible();
      await expect(models).toHaveText('测试服务 · chat-b · 高');
      const trace = page.getByRole('button', { name: '轨迹', exact: true });
      const messages = page.getByRole('log', { name: '对话消息' });
      const log = page.locator('.chat-log');
      const scrollTop = await log.evaluate((box) => {
        box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
        return box.scrollTop;
      });
      expect(scrollTop).toBeGreaterThan(0);
      await trace.click();
      await expect(trace).toHaveAttribute('aria-pressed', 'true');
      await expect(messages).toBeHidden();
      await expect(input).toBeHidden();
      const records = page.getByRole('region', { name: '轨迹记录' });
      const reply = records.getByRole('button', { name: /来自 chat-a 的回答/ });
      const panel = page.getByRole('region', { name: '轨迹详情' });
      await expect(records.getByText('第 1 轮')).toBeVisible();
      await expect(reply.getByText(/^\d+(?:ms|\.\ds)$/)).toBeVisible();
      await reply.click();
      await expect(panel).toContainText('长对话内容');
      await expect(records).toBeHidden();
      await expect(panel).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(reply).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(trace).toBeFocused();
      await expect(records).toBeHidden();
      await expect(messages).toBeVisible();
      await expect(input).toBeInViewport();
      expect(await log.evaluate((box) => box.scrollTop)).toBe(scrollTop);
      await page.getByRole('button', { name: /上下文用量/ }).click();
      const context = page.getByRole('region', { name: '上下文窗口' });
      await expect(context).toBeInViewport({ ratio: 1 });
      await expect(context).toContainText('128,000 tokens');
      await context.getByRole('button', { name: '立即压缩上下文' }).click();
      await expect(page.getByText(/没有可压缩的早期内容/)).toBeVisible();
      expect(received).toHaveLength(2);
      await expect(page.getByRole('button', { name: '项目读写' })).toHaveCount(
        0,
      );
      const sidebar = page.getByRole('complementary', { name: '项目列表' });
      const plus = sidebar.getByRole('button', { name: '新建对话' });
      const first = sidebar.getByRole('button', { name: '第一问 more' });
      await expect(first).toHaveAttribute('aria-current', 'true');
      const projectRow = sidebar.getByRole('button', {
        name: basename(project),
        exact: true,
      });
      await page.mouse.move(600, 100);
      const selected = await themeColor(page, '--selected');
      const hover = await themeColor(page, '--hover');
      expect(selected).not.toBe(hover);
      await expect(first).toHaveCSS('background-color', selected);
      await expect(projectRow).toHaveCSS(
        'background-color',
        'rgba(0, 0, 0, 0)',
      );
      await expect(plus).toHaveCSS('opacity', '0');
      await projectRow.hover();
      await expect(projectRow).toHaveCSS('background-color', hover);
      await expect(first).toHaveCSS('background-color', selected);
      await expect(plus).toHaveCSS('opacity', '1');
      await plus.click();
      await expect(
        page.getByRole('button', { name: `切换项目：${basename(project)}` }),
      ).toBeVisible();
      await expect(input).toBeFocused();
      await expect(models).toHaveText('测试服务 · chat-b · 高');
      expect(await page.evaluate(() => window.lure.chat.list())).toHaveLength(
        1,
      );
      const fileTask = '请写入并读取 note.txt，核对修改后的文件内容并总结结果';
      await input.fill(fileTask);
      await input.press('Enter');
      const steps = page.getByRole('button', { name: /读取 1 个文件.*6 步/ });
      await steps.click();
      await expect(page.getByText('退出码 0', { exact: true })).toBeVisible();
      const failure = page.getByText('exit 7', { exact: true });
      const error = await themeColor(page, '--error');
      await expect(failure).toHaveCSS('color', error);
      await failure.click();
      const output = page.locator('.work-terminal pre');
      await expect(output).toContainText(/\ndiagnostic$/);
      const codeText = await themeColor(page, '--code-text');
      expect(codeText).not.toBe(error);
      await expect(output).toHaveCSS('color', codeText);
      await expectColor(output, 'background-color', '--terminal');
      await failure.click();
      await expectColor(
        page.locator('.chat-user-bubble'),
        'background-color',
        '--chat-user-bg',
      );
      await expect(page.getByText('已写入', { exact: true })).toBeVisible();
      await expect(page.getByText('已读取', { exact: true })).toBeVisible();
      await expect(
        page.getByRole('button', { name: '发送消息' }),
      ).toBeVisible();
      expect(readFileSync(join(project, 'note.txt'), 'utf8')).toContain(
        '修改后的第 510 行',
      );
      await expect(page.getByText('+510', { exact: true })).toBeVisible();
      writeFileSync(join(project, 'note.txt'), '外部修改');
      await page.reload();
      await steps.click();
      await expect(page.getByText('note.txt', { exact: true })).toHaveCount(3);
      const script = page.getByRole('article', { name: 'CodeMode' });
      await script.locator('summary').click();
      await expect(script.getByLabel('嵌套工具调用')).toContainText(
        'read note.txt',
      );
      await expect(script.locator('pre').last()).toContainText('脚本验证成功');
      await expect(script.locator('pre').first()).toContainText('tools.read');
      await script.locator('summary').click();
      const write = page.getByRole('article', { name: '写入 note.txt' });
      await write.locator('summary').click();
      await expect(write.locator('pre')).toHaveText('项目内写入');
      await write.locator('summary').click();
      const edit = page.getByRole('article', { name: '修改 note.txt' });
      await edit.locator('summary').click();
      await expect(edit.locator('.diff-line')).toHaveCount(12);
      for (const kind of ['add', 'remove']) {
        const line = edit.locator(`.diff-line[data-diff="${kind}"]`).first();
        await expectColor(line, 'background-color', `--diff-${kind}-bg`);
        await expectColor(
          line.locator('.diff-head'),
          'color',
          `--diff-${kind}`,
        );
      }
      await edit.getByRole('button', { name: /加载更多/ }).click();
      await expect(edit.locator('.diff-line').last()).toContainText(
        '修改后的第 510 行',
      );
      await edit.locator('summary').click();
      await page.getByText('已读取', { exact: true }).click();
      await expect(page.getByText('项目内写入', { exact: true })).toBeVisible();
      expect(readFileSync(join(project, 'note.txt'), 'utf8')).toBe('外部修改');
      expect(received).toHaveLength(afterFiles);
      expect(received[2]?.model).toBe('chat-b');
      expect(
        received[2]?.messages
          .filter((m) => m.role === 'user')
          .map((m) => m.content),
      ).toEqual([fileTask]);
      const second = sidebar.getByRole('button', { name: fileTask });
      await expect(second).toHaveAttribute('aria-current', 'true');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await first.hover();
      await expect(first.locator('.session-label > span')).toHaveCSS(
        'animation-name',
        'none',
      );
      await expectTitleMarquee(second);
      const tab = page.getByRole('tab', { name: fileTask });
      await expectTitleMarquee(tab);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await tab.hover();
      await expect(tab.locator('.session-label')).toHaveCSS(
        'text-overflow',
        'ellipsis',
      );
      await page.emulateMedia({ reducedMotion: null });
      await first.click();
      await expect(
        page.getByText('来自 chat-a 的回答', { exact: true }),
      ).toBeVisible();
      await expect(page.getByText('已读取', { exact: true })).toHaveCount(0);
      await second.click();
      await expect(steps).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByText('已读取', { exact: true })).toBeVisible();
      await expect(page.getByText('项目内写入', { exact: true })).toBeVisible();
      expect(received).toHaveLength(afterFiles);
      // 同一个 Agent 上同时中断两个会话，核查历史不得自行重放。
      for (const text of ['并行甲', '并行乙']) {
        await plus.click();
        await input.fill(text);
        await input.press('Enter');
        await expect(
          page.getByText('来自 chat-b', { exact: true }),
        ).toBeVisible();
      }
      await page.reload();
      await expect(
        page.getByText('来自 chat-b', { exact: true }),
      ).toBeVisible();
      const a = sidebar.getByRole('button', { name: /并行甲/ });
      await a.click();
      await expect(
        page.getByText('来自 chat-b', { exact: true }),
      ).toBeVisible();
      const pid = await app.evaluate(
        ({ app }) =>
          app.getAppMetrics().find((m) => m.name === 'Lure Agent')?.pid,
      );
      if (!pid) throw Error('未找到 Agent');
      process.kill(pid, 'SIGKILL');
      const discard = page.getByRole('button', { name: '放弃任务' });
      await expect(discard).toBeVisible({ timeout: 15000 });
      await expect(page.getByText(/Agent 异常退出，任务已中断/)).toBeVisible();
      expect(received).toHaveLength(afterFiles + 2);
      await expect(page.getByRole('main')).toHaveAttribute(
        'data-agent-ready',
        'true',
      );
      await discard.click();
      await expect(page.getByText('已停止生成。')).toBeVisible();
      await sidebar.getByRole('button', { name: /并行乙/ }).click();
      const resume = page.getByRole('button', { name: /恢复任务/ });
      await expect(resume).toBeVisible();
      await expect(page.getByText(/Agent 异常退出，任务已中断/)).toBeVisible();
      expect(received).toHaveLength(afterFiles + 2);
      await resume.click();
      await expect(page.getByText('恢复输出', { exact: true })).toBeVisible();
      complete();
      await expect(
        page.getByText('恢复输出 的回答', { exact: true }),
      ).toBeVisible();
      expect(received).toHaveLength(afterFiles + 3);
      expect(
        received
          .at(-1)
          ?.messages.filter((m) => m.role === 'user')
          .map((m) => m.content),
      ).toEqual(['并行乙']);
      await a.click();
      await expect(discard).toHaveCount(0);
      expect(received).toHaveLength(afterFiles + 3);
      // 排队中的消息在刷新后仍可单条撤回，且只在原任务回答后进入历史。
      await plus.click();
      await input.fill('先分析');
      await input.press('Enter');
      await expect(
        page.getByText('来自 chat-b', { exact: true }),
      ).toBeVisible();
      await input.fill('随后总结');
      await input.press('Alt+Enter');
      await expect(input).toHaveValue('');
      await input.fill('这条撤回');
      await page.getByRole('button', { name: '后续执行' }).click();
      const queue = page.getByLabel('待处理的后续消息');
      await expect(queue).toContainText('这条撤回');
      await page.reload();
      await expect(queue).toContainText('随后总结');
      await queue.getByRole('button', { name: '撤回第 2 条后续消息' }).click();
      await expect(queue).not.toContainText('这条撤回');
      expect(received).toHaveLength(afterFiles + 4);
      complete();
      await expect(queue).toHaveCount(0);
      await expect(page.getByRole('log').getByText('随后总结')).toHaveCount(1);
      await expect.poll(() => received.length).toBe(afterFiles + 5);
      expect(received.at(-1)?.messages.at(-1)).toMatchObject({
        role: 'user',
        content: '随后总结',
      });
      complete();
      await expect(
        page.getByRole('button', { name: '发送消息' }),
      ).toBeVisible();
      await expect(page.getByText('这条撤回')).toHaveCount(0);
      expect(received).toHaveLength(afterFiles + 5);
    } finally {
      complete();
      await app.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
