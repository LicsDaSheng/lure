import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { ModelRepository } from '../../src/main/models/repository';
import { ModelService } from '../../src/main/models/service';
import { temp } from '../fixtures/temp';

function setup(path = temp()) {
  const db = openApp(path);
  const repo = new ModelRepository(db);
  const vault = {
    seal: (value: string) =>
      Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
    open: (value: Uint8Array) =>
      Buffer.from(Buffer.from(value).toString().slice(7), 'base64').toString(),
  };
  const fetchModels =
    vi.fn<ConstructorParameters<typeof ModelService>[1]['discover']>();
  const codexList =
    vi.fn<ConstructorParameters<typeof ModelService>[1]['codexList']>();
  const login = vi.fn<ConstructorParameters<typeof ModelService>[1]['login']>();
  const usage = vi.fn<ConstructorParameters<typeof ModelService>[1]['usage']>();
  const service = new ModelService(repo, {
    vault,
    usage,
    discover: fetchModels,
    codexList,
    login,
    openBrowser: vi.fn(),
    notify: vi.fn(),
  });
  return { db, repo, service, fetchModels, usage, codexList, login, path };
}
const compatible = {
  kind: 'openai_compatible',
  name: '测试网关',
  baseUrl: 'https://gateway.example/v1/',
  apiKey: 'fixture-key',
  modelIds: ['local'],
} as const;

test('相同提供商合并额度查询，替换密钥或断开后不复用旧余额', async () => {
  const { db, service, usage, fetchModels } = setup();
  try {
    fetchModels.mockResolvedValue([]);
    const id = service.save({ kind: 'deepseek', apiKey: 'first' });
    const first = {
      kind: 'deepseek' as const,
      balances: [{ currency: 'CNY' as const, total: '18.00' }],
    };
    usage.mockResolvedValueOnce(first).mockRejectedValueOnce(Error('private'));
    expect(await Promise.all([service.usage(id), service.usage(id)])).toEqual([
      first,
      first,
    ]);
    expect(usage).toHaveBeenCalledOnce();
    service.save({ kind: 'deepseek', id, apiKey: 'second' });
    await expect(service.usage(id)).rejects.toThrow('unavailable');
    expect(usage).toHaveBeenLastCalledWith(
      'deepseek',
      'second',
      undefined,
      expect.any(AbortSignal),
    );
    service.disconnect(id);
    await expect(service.usage(id)).rejects.toThrow('unavailable');
    expect(usage).toHaveBeenCalledTimes(2);
  } finally {
    service.close();
    db.close();
  }
});

test('兼容配置安全落库，重启读取缓存，刷新失败保留模型', async () => {
  const first = setup();
  first.fetchModels.mockResolvedValue([{ id: 'remote', name: '远程模型' }]);
  const id = first.service.save({
    ...compatible,
    modelIds: [...compatible.modelIds],
  });
  await first.service.refresh(id);
  expect(
    first.service.snapshot().providers[0]?.models.map((m) => m.id),
  ).toEqual(['local', 'remote']);
  expect(JSON.stringify(first.service.snapshot())).not.toContain('fixture-key');
  const stored = first.repo.credential(id);
  if (!stored) throw Error('凭据未保存');
  expect(Buffer.from(stored.encrypted).toString()).not.toContain('fixture-key');
  first.db.close();
  const second = setup(first.path);
  try {
    expect(second.service.snapshot().providers[0]?.models).toHaveLength(2);
    second.fetchModels.mockRejectedValue(new Error('模拟断网'));
    await second.service.startup();
    expect(second.fetchModels).toHaveBeenCalledOnce();
    expect(second.service.snapshot().providers[0]).toMatchObject({
      refresh: 'unavailable',
      models: [{ id: 'local' }, { id: 'remote' }],
    });
  } finally {
    second.db.close();
  }
});

test('Codex 密文提交后才同步目录，取消的迟到授权不写入数据库', async () => {
  const { db, service, repo, login, codexList } = setup();
  const token = {
    type: 'oauth' as const,
    access: 'mock-access',
    refresh: 'mock-refresh',
    expires: Date.now() + 60_000,
  };
  try {
    login.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          service.cancelLogin();
          resolve(token);
        }),
    );
    service.startLogin();
    await vi.waitFor(() => expect(login).toHaveBeenCalledOnce());
    expect(service.snapshot().providers).toEqual([]);
    login.mockResolvedValueOnce(token);
    codexList.mockImplementationOnce(async () => {
      const provider = repo.byKind('openai_codex');
      expect(provider && repo.credential(provider.id)?.type).toBe('oauth');
      return [{ id: 'sdk-model', name: 'SDK 模型' }];
    });
    service.startLogin();
    await vi.waitFor(() =>
      expect(service.snapshot().providers[0]?.models).toMatchObject([
        { id: 'sdk-model', source: 'sdk' },
      ]),
    );
  } finally {
    service.close();
    db.close();
  }
});

test('换网关不能复用原密钥，配置变动后的迟到目录不会提交', async () => {
  const { db, service, fetchModels } = setup();
  try {
    let resolve!: (value: { id: string; name: string }[]) => void;
    fetchModels
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValue([{ id: 'new', name: '新模型' }]);
    const id = service.save({ ...compatible, modelIds: ['local'] });
    await vi.waitFor(() => expect(fetchModels).toHaveBeenCalledOnce());
    expect(() =>
      service.save({
        ...compatible,
        id,
        baseUrl: 'https://new.example/v1',
        apiKey: '',
        modelIds: ['local'],
      }),
    ).toThrow();
    service.save({
      ...compatible,
      id,
      baseUrl: 'https://new.example/v1',
      apiKey: 'new-key',
      modelIds: ['local'],
    });
    await service.refresh(id);
    resolve([{ id: 'stale', name: '迟到模型' }]);
    await vi.waitFor(() =>
      expect(service.snapshot().providers[0]?.models.map((m) => m.id)).toEqual([
        'local',
        'new',
      ]),
    );
  } finally {
    service.close();
    db.close();
  }
});

test('成功刷新只把缺失的远程模型标为缺失，保留手填模型；断开不删除缓存', async () => {
  const { db, service, fetchModels } = setup();
  try {
    fetchModels
      .mockResolvedValueOnce([
        { id: 'local', name: '网关名称' },
        { id: 'removed', name: '远程模型' },
      ])
      .mockResolvedValueOnce([]);
    const id = service.save({ ...compatible, modelIds: ['local'] });
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual(['local', 'removed']);
    service.setModelEnabled(id, 'removed', false);
    expect(service.enabledModelIds(id)).toEqual(['local']);
    await service.refresh(id);
    expect(service.snapshot().providers[0]?.models).toMatchObject([
      { id: 'local', manual: true },
      { id: 'removed', missing: true, enabled: false },
    ]);
    service.disconnect(id);
    expect(service.snapshot().providers[0]).toMatchObject({
      credential: 'missing',
      models: [{ id: 'local' }, { id: 'removed' }],
    });
    await service.refresh(id);
    expect(fetchModels).toHaveBeenCalledTimes(2);
    service.disconnect(id, true);
    expect(service.snapshot().providers).toEqual([]);
  } finally {
    service.close();
    db.close();
  }
});

test('密钥存储不可用时授权不落库，也不触发模型刷新', async () => {
  const db = openApp(temp());
  const repo = new ModelRepository(db);
  const codexList = vi.fn();
  const service = new ModelService(repo, {
    vault: {
      seal: () => {
        throw Error('系统密钥不可用');
      },
      open: vi.fn(),
    },
    discover: vi.fn(),
    usage: vi.fn(),
    openBrowser: vi.fn(),
    notify: vi.fn(),
    codexList,
    login: async () => ({
      type: 'oauth',
      access: 'fixture',
      refresh: 'fixture',
      expires: Date.now() + 60_000,
    }),
  });
  try {
    service.startLogin();
    await vi.waitFor(() =>
      expect(service.snapshot().login.state).toBe('storage'),
    );
    expect(service.snapshot().providers).toEqual([]);
    expect(codexList).not.toHaveBeenCalled();
  } finally {
    service.close();
    db.close();
  }
});

test('过期 Codex 凭据单次续期并更新密文版本，目录仍来自 SDK', async () => {
  const db = openApp(temp());
  const repo = new ModelRepository(db);
  const id = crypto.randomUUID();
  const token = {
    type: 'oauth' as const,
    access: 'fixture-old',
    refresh: 'fixture-old-refresh',
    expires: Date.now() - 500,
  };
  const next = {
    ...token,
    accountId: 'account',
    access: 'fixture-new',
    refresh: 'fixture-new-refresh',
    expires: Date.now() + 60_000,
  };
  const vault = {
    seal: (value: string) => Buffer.from(value).reverse(),
    open: (value: Uint8Array) => Buffer.from(value).reverse().toString(),
  };
  const renew = vi.fn().mockResolvedValue(next);
  const codexList = vi
    .fn()
    .mockResolvedValue([{ id: 'sdk-entry', name: '目录测试模型' }]);
  repo.save(
    { id, kind: 'openai_codex', name: 'OpenAI Codex', baseUrl: null },
    {
      type: 'oauth',
      encrypted: vault.seal(JSON.stringify(token)),
      expires: token.expires,
    },
  );
  const usage = vi.fn().mockResolvedValue({
    kind: 'openai_codex',
    remainingPercent: 20,
    resetsAt: Date.now() + 3600000,
  });
  const service = new ModelService(repo, {
    vault,
    usage,
    renew,
    codexList,
    discover: vi.fn(),
    login: vi.fn(),
    openBrowser: vi.fn(),
    notify: vi.fn(),
  });
  try {
    await Promise.all([
      service.startup(),
      service.refresh(id),
      service.usage(id),
    ]);
    expect(renew).toHaveBeenCalledOnce();
    expect(usage).toHaveBeenCalledWith(
      'openai_codex',
      'fixture-new',
      'account',
      expect.any(AbortSignal),
    );
    const stored = repo.credential(id);
    expect(stored).toMatchObject({ version: 2, expires: next.expires });
    expect(stored && JSON.parse(vault.open(stored.encrypted))).toEqual(next);
    expect(service.snapshot().providers[0]).toMatchObject({
      credential: 'saved',
      models: [{ id: 'sdk-entry', source: 'sdk' }],
    });
    expect(JSON.stringify(service.snapshot())).not.toContain('fixture-new');
  } finally {
    service.close();
    db.close();
  }
});
