import { afterEach, expect, test, vi } from 'vitest';
import type { WorkerReply } from '../shared/ipc';
import { codex } from './codex';

const access = `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' } })).toString('base64url')}.fixture`;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('使用 SDK 目录和浏览器授权交互，交换请求携带 PKCE 且返回规范凭据', async () => {
  // 手动分支不要求测试环境开放回调端口。所有令牌请求均被拦截。
  vi.stubEnv('PI_OAUTH_CALLBACK_HOST', '192.0.2.253');
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async (url, init) => {
      expect(url).toBe('https://auth.openai.com/oauth/token');
      const body = new URLSearchParams(init?.body as URLSearchParams);
      expect(body.get('grant_type')).toBe('authorization_code');
      expect(body.get('code')).toBe('fixture-code');
      expect(body.get('code_verifier')).toBeTruthy();
      return Response.json({
        access_token: access,
        refresh_token: 'fixture-refresh',
        expires_in: 3600,
      });
    });
  vi.stubGlobal('fetch', fetch);
  const replies: WorkerReply[] = [];
  const agent = codex((reply) => replies.push(reply));
  try {
    const catalogId = crypto.randomUUID();
    agent.receive({ type: 'codex-list', requestId: catalogId });
    expect(replies[0]).toMatchObject({
      type: 'codex-result',
      requestId: catalogId,
      value: expect.arrayContaining([
        expect.objectContaining({ id: expect.any(String) }),
      ]),
    });
    const requestId = crypto.randomUUID();
    agent.receive({ type: 'codex-login', requestId });
    await vi.waitFor(() =>
      expect(replies).toContainEqual({ type: 'codex-prompt', requestId }),
    );
    const browser = replies.find((reply) => reply.type === 'codex-browser');
    if (browser?.type !== 'codex-browser') throw Error('未收到浏览器地址');
    const url = new URL(browser.url);
    expect(url.origin).toBe('https://auth.openai.com');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const callback = new URL(
      'http://localhost:1455/auth/callback?code=fixture-code',
    );
    callback.searchParams.set('state', url.searchParams.get('state') ?? '');
    agent.receive({ type: 'codex-manual', requestId, value: callback.href });
    await vi.waitFor(() =>
      expect(replies).toContainEqual({
        type: 'codex-result',
        requestId,
        value: {
          type: 'oauth',
          access,
          refresh: 'fixture-refresh',
          accountId: 'fixture-account',
          expires: expect.any(Number),
        },
      }),
    );
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    agent.close();
  }
});

test('明确失效的续期返回分类错误，脱敏响应正文', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response('invalid_grant sensitive-response', { status: 400 }),
      ),
  );
  const send = vi.fn<(reply: WorkerReply) => void>();
  const agent = codex(send);
  const requestId = crypto.randomUUID();
  try {
    agent.receive({
      type: 'codex-renew',
      requestId,
      credential: {
        type: 'oauth',
        access,
        refresh: 'fixture-refresh',
        expires: 1,
      },
    });
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        type: 'codex-failed',
        requestId,
        reason: 'auth',
      }),
    );
    expect(JSON.stringify(send.mock.calls)).not.toContain('sensitive-response');
  } finally {
    agent.close();
  }
});
