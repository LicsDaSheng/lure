import { expect, test, vi } from 'vitest';
import { temp } from '../../../tests/fixtures/temp';
import { openApp } from '../database';
import type { Host } from '../runtime/host';
import { desktopModels } from './desktop';

const electron = vi.hoisted(() => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
    encryptString: vi.fn((value: string) => Buffer.from(value).reverse()),
    decryptString: vi.fn((value: Buffer) =>
      Buffer.from(value).reverse().toString(),
    ),
  },
  shell: { openExternal: vi.fn(async () => {}) },
}));
vi.mock('electron', () => electron);

test('桌面授权适配器只打开校验过的 OpenAI 页面，交互及凭据不进入界面快照', async () => {
  const db = openApp(temp());
  const submitCodex = vi.fn<Host['submitCodex']>();
  let answer: (() => void) | undefined;
  const url = 'https://auth.openai.com/oauth/authorize?state=current';
  const codex = vi.fn<Host['codex']>(async (cmd, _signal, progress) => {
    if (cmd.type === 'codex-list')
      return {
        type: 'codex-result',
        requestId: cmd.requestId,
        value: [{ id: 'listing', name: '模型目录' }],
      };
    progress?.({ type: 'codex-browser', requestId: cmd.requestId, url });
    progress?.({ type: 'codex-prompt', requestId: cmd.requestId });
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    return {
      type: 'codex-result',
      requestId: cmd.requestId,
      value: {
        type: 'oauth',
        access: 'mock-access',
        refresh: 'mock-refresh',
        expires: Date.now() + 3600_000,
      },
    };
  });
  const service = desktopModels(
    db,
    { codex, submitCodex } as unknown as Host,
    vi.fn(),
  );
  try {
    service.startLogin();
    await vi.waitFor(() =>
      expect(service.snapshot().login).toEqual({
        state: 'browser',
        manual: true,
      }),
    );
    expect(electron.shell.openExternal).toHaveBeenCalledWith(url);
    expect(JSON.stringify(service.snapshot())).not.toContain('state=current');
    expect(() =>
      service.submitCallback(
        'http://localhost:1455/auth/callback?code=test&state=wrong',
      ),
    ).toThrow('invalid');
    expect(submitCodex).not.toHaveBeenCalled();
    service.submitCallback(
      'http://localhost:1455/auth/callback?code=test&state=current',
    );
    expect(submitCodex).toHaveBeenCalledOnce();
    answer?.();
    await vi.waitFor(() =>
      expect(service.snapshot().providers[0]?.models).toMatchObject([
        { id: 'listing', source: 'sdk' },
      ]),
    );
    expect(electron.safeStorage.encryptString).toHaveBeenCalledOnce();
    expect(JSON.stringify(service.snapshot())).not.toContain('mock-refresh');
  } finally {
    answer?.();
    service.close();
    db.close();
  }
});
