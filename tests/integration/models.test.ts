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
  return {
    db,
    repo,
    service,
    fetchModels,
    usage,
    codexList,
    login,
    path,
    vault,
  };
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
  if (!stored?.encrypted) throw Error('凭据未保存');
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

test('兼容网关图片能力按实例和模型隔离，手动开关优先且刷新、重启后保留', async () => {
  const first = setup();
  const input = { ...compatible, modelIds: ['local'] };
  const remote = { id: 'remote', name: '远程', reportedVision: true };
  let id: string;
  try {
    first.fetchModels.mockResolvedValue([remote]);
    id = first.service.save(input);
    const other = first.service.save({
      ...input,
      name: '另一个网关',
      apiKey: null,
    });
    await first.service.startup();
    const vision = async (provider: string) =>
      (await first.service.forChat(provider, 'local')).visionModels;
    expect(await vision(id)).toEqual(['remote']);
    first.service.setModelVision(id, 'local', true);
    first.service.setModelVision(id, 'remote', false);
    await first.service.refresh(id);
    expect(await vision(id)).toEqual(['local']);
    expect(await vision(other)).toEqual(['remote']);
    expect(() => first.service.setModelVision(id, 'unknown', true)).toThrow(
      'invalid',
    );
  } finally {
    first.service.close();
    first.db.close();
  }
  const { db, service } = setup(first.path);
  try {
    const vision = async () =>
      (await service.forChat(id, 'local')).visionModels;
    expect(await vision()).toEqual(['local']);
    service.setModelVision(id, 'remote', null);
    expect(await vision()).toEqual(['local', 'remote']);
    service.setModelEnabled(id, 'remote', false);
    expect(await vision()).toEqual(['local']);
    service.setModelVision(id, 'local', null);
    expect(await vision()).toEqual([]);
  } finally {
    service.close();
    db.close();
  }
});

test('网关目录移除模型、撤回声明或更换地址后不再沿用旧图片能力', async () => {
  const { db, service, fetchModels } = setup();
  try {
    const input = { ...compatible, modelIds: ['local', 'second'] };
    fetchModels
      .mockResolvedValueOnce(
        input.modelIds.map((id) => ({ id, name: id, reportedVision: true })),
      )
      .mockResolvedValueOnce([{ id: 'second', name: 'second' }])
      .mockResolvedValue([]);
    const id = service.save(input);
    await service.refresh(id);
    const vision = async () =>
      (await service.forChat(id, 'local')).visionModels;
    expect(await vision()).toEqual(['local', 'second']);
    await service.refresh(id);
    expect(await vision()).toEqual([]);
    service.setModelVision(id, 'local', true);
    service.save({ ...input, id, baseUrl: 'https://new.example/v1' });
    await service.refresh(id);
    expect(await vision()).toEqual([]);
  } finally {
    service.close();
    db.close();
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

test('远程 HTTP 需确认，两个兼容网关的同名模型分别使用各自的地址和密钥', async () => {
  const { db, service, fetchModels } = setup();
  const gateway = { ...compatible, modelIds: ['local'] };
  const http = {
    ...gateway,
    name: 'HTTP 网关',
    baseUrl: 'http://gateway.example/v1/',
    apiKey: 'http-key',
  };
  try {
    fetchModels.mockResolvedValue([]);
    await expect(service.test(http)).rejects.toThrow('invalid');
    expect(() => service.save(http)).toThrow('invalid');
    expect(fetchModels).not.toHaveBeenCalled();
    expect(service.snapshot().providers).toHaveLength(0);

    const httpsId = service.save(gateway);
    await service.refresh(httpsId);
    const confirmed = { ...http, allowRemoteHttp: true };
    const downgrade = { ...confirmed, id: httpsId, apiKey: '' };
    await expect(service.test(downgrade)).rejects.toThrow('invalid');
    expect(() => service.save(downgrade)).toThrow('invalid');
    await expect(service.test(confirmed)).resolves.toBe('ready');
    const httpId = service.save(confirmed);
    await service.refresh(httpId);
    expect(fetchModels).toHaveBeenLastCalledWith(
      'http://gateway.example/v1',
      'http-key',
      true,
      expect.any(AbortSignal),
    );
    expect(service.snapshot().providers).toHaveLength(2);
    await expect(service.forChat(httpsId, 'local')).resolves.toMatchObject({
      baseUrl: 'https://gateway.example/v1',
      key: 'fixture-key',
    });
    await expect(service.forChat(httpId, 'local')).resolves.toMatchObject({
      baseUrl: 'http://gateway.example/v1',
      key: 'http-key',
    });
  } finally {
    service.close();
    db.close();
  }
});

test('兼容网关可以无密钥测试、保存、重启和对话，断开后不再连接', async () => {
  const input = {
    kind: 'openai_compatible' as const,
    name: '无密钥网关',
    baseUrl: 'http://gateway.example:9400/openai/v1',
    allowRemoteHttp: true,
    modelIds: ['local'],
  };
  const first = setup();
  const seal = vi.spyOn(first.vault, 'seal');
  const open = vi.spyOn(first.vault, 'open');
  first.fetchModels.mockResolvedValue([]);
  let id: string;
  try {
    await expect(first.service.test(input)).resolves.toBe('ready');
    id = first.service.save({ ...input, apiKey: '' });
    await first.service.refresh(id);
    expect(first.repo.credential(id)).toMatchObject({
      type: 'none',
      encrypted: null,
    });
    expect(seal).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  } finally {
    first.service.close();
    first.db.close();
  }
  const { db, service, fetchModels } = setup(first.path);
  try {
    fetchModels.mockResolvedValue([]);
    await service.startup();
    expect(fetchModels).toHaveBeenCalledWith(
      input.baseUrl,
      '',
      true,
      expect.any(AbortSignal),
    );
    expect(service.snapshot().providers[0]).toMatchObject({
      credential: 'none',
      refresh: 'ready',
    });
    await expect(service.forChat(id, 'local')).resolves.toMatchObject({
      baseUrl: input.baseUrl,
      key: '',
    });
    service.disconnect(id);
    await service.refresh(id);
    expect(fetchModels).toHaveBeenCalledOnce();
    expect(service.snapshot().providers[0]?.credential).toBe('missing');
    await expect(service.forChat(id, 'local')).rejects.toThrow('unavailable');
  } finally {
    service.close();
    db.close();
  }
});

test('兼容网关编辑留空保留原密钥，显式切换才移除，官方服务仍需认证', async () => {
  const { db, service, fetchModels, repo } = setup();
  try {
    fetchModels.mockResolvedValue([]);
    expect(() => service.save({ kind: 'deepseek', apiKey: '' })).toThrow(
      'invalid',
    );
    const id = service.save({ ...compatible, modelIds: ['local'] });
    await service.refresh(id);
    const edit = { ...compatible, id, modelIds: ['local'], apiKey: '' };
    service.save(edit);
    await expect(service.forChat(id, 'local')).resolves.toMatchObject({
      key: compatible.apiKey,
    });
    const anonymous = { ...edit, apiKey: null };
    await service.test(anonymous);
    expect(fetchModels).toHaveBeenLastCalledWith(
      'https://gateway.example/v1',
      '',
      true,
      expect.any(AbortSignal),
    );
    expect(repo.credential(id)?.type).toBe('api_key');
    service.save(anonymous);
    expect(repo.credential(id)?.encrypted).toBeNull();
    await expect(service.forChat(id, 'local')).resolves.toMatchObject({
      key: '',
    });
    service.save({ ...edit, apiKey: 'new-key' });
    await expect(service.forChat(id, 'local')).resolves.toMatchObject({
      key: 'new-key',
    });
    service.disconnect(id);
    expect(() => service.save(edit)).toThrow('invalid');
    await expect(service.test(edit)).rejects.toThrow('invalid');
    service.save(anonymous);
    expect(service.snapshot().providers[0]?.credential).toBe('none');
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
    expect(
      stored?.encrypted && JSON.parse(vault.open(stored.encrypted)),
    ).toEqual(next);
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
