import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test } from '@playwright/test';
import type {} from '../../src/preload/index.d';
import { temp } from '../fixtures/temp';

// 所有业务请求均指向本地测试网关；代理只转发该地址，不访问外网。
test('代理热切换、双进程请求、绕过规则与重启恢复', async () => {
  test.setTimeout(45000);
  const root = temp();
  const forwarded: string[] = [];
  const proxyPorts = new Set<number>();
  const sockets = new Set<Socket>();
  const gateway = createServer((req, res) => {
    if (req.socket.remotePort && proxyPorts.has(req.socket.remotePort))
      forwarded.push(req.url ?? '');
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '本地测试回复' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  const proxy = createServer((_req, res) => {
    res.writeHead(502);
    res.end();
  });
  for (const server of [gateway, proxy]) {
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
  }
  const target = gateway.address();
  const address = proxy.address();
  if (
    !target ||
    typeof target === 'string' ||
    !address ||
    typeof address === 'string'
  )
    throw Error('未启动测试服务');
  const endpoint = `http://127.0.0.1:${address.port}`;
  const tunnels: string[] = [];
  proxy.on('connect', (req, socket, head) => {
    tunnels.push(req.url ?? '');
    if (req.url !== `127.0.0.1:${target.port}`) {
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    const upstream = connect(target.port, '127.0.0.1', () => {
      if (upstream.localPort) proxyPorts.add(upstream.localPort);
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
  });
  try {
    for (const initial of [true, false]) {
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
        await page.getByRole('button', { name: '通用设置' }).click();
        const enabled = page.getByLabel('启用网络代理');
        const http = page.getByLabel('HTTP 代理', { exact: true });
        const https = page.getByLabel('HTTPS 代理', { exact: true });
        const noProxy = page.getByLabel('不使用代理的地址');
        const save = async () => {
          await page.getByRole('button', { name: '保存代理设置' }).click();
          await expect(page.getByText('代理设置已保存。')).toBeVisible();
        };
        const probe = () =>
          page.evaluate(
            (baseUrl) =>
              window.lure.models.test({
                kind: 'openai_compatible',
                baseUrl,
                modelIds: ['fixture'],
                name: '模拟网关',
                apiKey: 'fixture-only',
              }),
            `http://127.0.0.1:${target.port}/v1`,
          );
        const checkAgent = async () => {
          const before = forwarded.filter(
            (path) => path === '/v1/chat/completions',
          ).length;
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
              modelIds: ['fixture'],
              name: '模拟网关',
              apiKey: 'fixture-only',
            });
            const project = await window.lure.projects.open();
            const provider = (await window.lure.models.get()).providers[0];
            if (!project || !provider) throw Error('测试配置失败');
            const result = await window.lure.chat.send({
              projectId: project.id,
              providerId: provider.id,
              modelId: 'fixture',
              text: '测试',
              thinking: 'off',
              runId: crypto.randomUUID(),
            });
            if (result.state !== 'idle') throw Error('测试发送失败');
            await window.lure.models.disconnect(provider.id, true);
          }, `http://127.0.0.1:${target.port}/v1`);
          expect(
            forwarded.filter((path) => path === '/v1/chat/completions'),
          ).toHaveLength(before + 1);
        };
        if (initial) {
          await expect(enabled).not.toBeChecked();
          await enabled.check();
          await http.fill('socks5://127.0.0.1:7890');
          await page.getByRole('button', { name: '保存代理设置' }).click();
          await expect(
            page.getByText(/请检查代理地址及绕过列表/),
          ).toBeVisible();
          await http.fill(endpoint);
          await https.fill(endpoint);
          await noProxy.fill('localhost');
          await save();
          await page.getByRole('button', { name: '测试代理连接' }).click();
          await expect(page.getByText(/代理连接失败/)).toBeVisible();
          expect(tunnels).toContain('auth.openai.com:443');
          await page.evaluate(() =>
            window.lure.models.test({
              kind: 'openai_compatible',
              baseUrl: 'https://gateway.invalid/v1',
              modelIds: ['fixture'],
              name: '模拟网关',
              apiKey: 'fixture-only',
            }),
          );
          expect(tunnels).toContain('gateway.invalid:443');
          tunnels.length = 0;
          expect(await probe()).toBe('ready');
          expect(tunnels).toEqual([`127.0.0.1:${target.port}`]);
          await checkAgent();
          const pid = await app.evaluate(
            ({ app }) =>
              app.getAppMetrics().find((item) => item.name === 'Lure Agent')
                ?.pid,
          );
          if (!pid) throw Error('未找到测试 Agent');
          process.kill(pid, 'SIGKILL');
          await expect
            .poll(() =>
              app.evaluate(
                ({ app }, oldPid) =>
                  app.getAppMetrics().some((item) => item.pid === oldPid),
                pid,
              ),
            )
            .toBe(false);
          await page.evaluate(() => window.lure.system.health());
          await checkAgent();
        } else {
          await expect(enabled).toBeChecked();
          await expect(https).toHaveValue(endpoint);
          await checkAgent();
          const count = forwarded.filter(
            (path) => path === '/v1/models',
          ).length;
          expect(await probe()).toBe('ready');
          expect(
            forwarded.filter((path) => path === '/v1/models'),
          ).toHaveLength(count + 1);
          const db = new DatabaseSync(join(root, 'app.sqlite'));
          try {
            db.exec(`CREATE TRIGGER reject_proxy BEFORE UPDATE OF no_proxy ON settings
              WHEN NEW.no_proxy='rollback.invalid' BEGIN SELECT RAISE(ABORT,'拒绝测试写入'); END;`);
          } finally {
            db.close();
          }
          await noProxy.fill('rollback.invalid');
          await http.fill('http://127.0.0.1:1');
          await page.getByRole('button', { name: '保存代理设置' }).click();
          await expect(page.getByText(/代理设置未保存/)).toBeVisible();
          expect(
            await page.evaluate(() => window.lure.proxy.get()),
          ).toMatchObject({
            enabled: true,
            httpProxy: endpoint,
            noProxy: 'localhost',
          });
          expect(await probe()).toBe('ready');
          await checkAgent();
          await http.fill(endpoint);
          const activeCount = tunnels.length;
          await noProxy.fill('localhost,127.0.0.1,::1');
          await save();
          expect(await probe()).toBe('ready');
          expect(tunnels).toHaveLength(activeCount);
          await noProxy.fill('localhost');
          await http.fill('http://127.0.0.1:1');
          await save();
          expect(await probe()).toBe('unavailable');
          await enabled.uncheck();
          await save();
          expect(await probe()).toBe('ready');
          expect(tunnels).toHaveLength(activeCount);
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all(
      [gateway, proxy].map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    );
  }
});
