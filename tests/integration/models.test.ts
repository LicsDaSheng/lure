import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { controller } from '../../src/main/ipc/controller';
import { ModelFailure } from '../../src/main/models/discovery';
import { ModelRepository } from '../../src/main/models/repository';
import { ModelService } from '../../src/main/models/service';
import { Settings } from '../../src/main/repositories';
import { Host } from '../../src/main/runtime/host';
import { service as dispatch } from '../../src/main/services';
import { type Bridge, workerCommand } from '../../src/shared/ipc';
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
  const notify = vi.fn();
  const service = new ModelService(repo, {
    vault,
    usage,
    discover: fetchModels,
    codexList,
    login,
    openBrowser: vi.fn(),
    notify,
  });
  return {
    db,
    repo,
    service,
    notify,
    fetchModels,
    usage,
    codexList,
    login,
    path,
    vault,
  };
}
const connection = {
  kind: 'openai_compatible',
  baseUrl: 'https://gateway.example/v1/',
  apiKey: 'fixture-key',
} as const;
const compatible = {
  ...connection,
  name: '测试网关',
  modelIds: ['local'],
} as const;

test('发现网关模型只读、按 ID 去重，沿用地址和凭据保护且不返回异常详情', async () => {
  const { db, repo, service, fetchModels, notify } = setup();
  const http = { ...connection, baseUrl: 'http://gateway.example/v1' };
  try {
    await expect(service.discover(http)).rejects.toThrow('invalid');
    expect(fetchModels).not.toHaveBeenCalled();
    fetchModels
      .mockResolvedValueOnce([
        { id: 'remote', name: '旧名', reportedVision: true },
        { id: 'remote', name: '远程模型', reportedVision: false },
      ])
      .mockResolvedValue([]);
    await expect(
      service.discover({ ...http, allowRemoteHttp: true }),
    ).resolves.toEqual({
      state: 'ready',
      models: [{ id: 'remote', name: '远程模型', reportedVision: false }],
    });
    expect(service.snapshot().providers).toEqual([]);
    expect(notify).not.toHaveBeenCalled();

    const id = service.save({ ...compatible, modelIds: ['local'] });
    await service.refresh(id);
    const before = service.snapshot();
    const credential = repo.credential(id);
    notify.mockClear();
    const saved = { id, kind: connection.kind, baseUrl: connection.baseUrl };
    await expect(
      service.discover({
        ...saved,
        baseUrl: http.baseUrl,
        allowRemoteHttp: true,
      }),
    ).rejects.toThrow('invalid');
    await service.discover(saved);
    expect(fetchModels).toHaveBeenLastCalledWith(
      'https://gateway.example/v1',
      connection.apiKey,
      true,
      expect.any(AbortSignal),
    );
    await service.discover({ ...saved, apiKey: null });
    expect(fetchModels).toHaveBeenLastCalledWith(
      'https://gateway.example/v1',
      '',
      true,
      expect.any(AbortSignal),
    );
    for (const state of ['auth', 'manual', 'unavailable'] as const) {
      fetchModels.mockRejectedValueOnce(
        state === 'unavailable'
          ? Error(connection.apiKey)
          : new ModelFailure(state),
      );
      await expect(service.discover(saved)).resolves.toEqual({ state });
    }
    expect(service.snapshot()).toEqual(before);
    expect(repo.credential(id)).toEqual(credential);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    service.close();
    db.close();
  }
});

test('选择模式仅记录启用偏好，首次刷新失败后重启仍按实际目录区分手动与远程', async () => {
  const first = setup();
  let id: string;
  try {
    expect(() => first.service.save({ ...compatible, modelIds: [] })).toThrow(
      'invalid',
    );
    expect(() =>
      first.service.save({ ...compatible, modelIds: [], enabledModelIds: [] }),
    ).toThrow('invalid');
    first.fetchModels.mockRejectedValue(Error('断网'));
    id = first.service.save({
      ...compatible,
      modelIds: ['local', 'both'],
      enabledModelIds: ['local', 'remote', 'unverified'],
    });
    await first.service.refresh(id);
    expect(first.service.enabledModelIds(id)).toEqual(['local']);
    await expect(first.service.forChat(id, 'remote')).rejects.toThrow(
      'invalid',
    );
  } finally {
    first.service.close();
    first.db.close();
  }
  const { db, repo, service, fetchModels } = setup(first.path);
  try {
    fetchModels.mockResolvedValue([
      { id: 'remote', name: '远程' },
      { id: 'both', name: '重名' },
      { id: 'new', name: '以后新增' },
    ]);
    await service.startup();
    expect(repo.models(id)).toMatchObject([
      {
        id: 'both',
        name: '重名',
        manual: true,
        source: 'remote',
        enabled: false,
      },
      { id: 'local', manual: true, source: null, enabled: true },
      { id: 'new', manual: false, source: 'remote', enabled: false },
      { id: 'remote', manual: false, source: 'remote', enabled: true },
    ]);
    await expect(service.forChat(id, 'unverified')).rejects.toThrow('invalid');
    service.enableModels(id, ['remote', 'local'], false);
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual([]);
  } finally {
    service.close();
    db.close();
  }
});

test('纯远程网关编辑保留开关，换密钥不继承旧目录可用性，重新选择时整体替换', async () => {
  const { db, service, fetchModels, repo } = setup();
  try {
    const a = { id: 'a', name: 'A' },
      b = { id: 'b', name: 'B' };
    fetchModels.mockResolvedValue([a, b, { id: 'old', name: '旧账号模型' }]);
    const id = service.save({
      ...compatible,
      modelIds: [],
      enabledModelIds: ['a'],
    });
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual(['a']);
    service.setModelEnabled(id, 'a', false);
    service.setModelEnabled(id, 'b', true);
    const edit = {
      ...compatible,
      id,
      modelIds: [],
      name: '新名称',
      apiKey: '',
    };
    expect(service.save(edit)).toBe(id);
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual(['b']);

    fetchModels
      .mockRejectedValueOnce(new ModelFailure('auth'))
      .mockResolvedValue([a, b, { id: 'new', name: '新账号模型' }]);
    service.save({ ...edit, apiKey: 'new-key' });
    await service.refresh(id);
    expect(repo.models(id)).toEqual([]);
    await expect(service.forChat(id, 'b')).rejects.toThrow('invalid');
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual(['b']);
    await expect(service.forChat(id, 'b')).resolves.toMatchObject({
      key: 'new-key',
    });
    const moved = { ...edit, baseUrl: 'https://new.example', apiKey: null };
    service.save({ ...moved, enabledModelIds: ['new'] });
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual(['new']);
    service.save({ ...moved, enabledModelIds: [] });
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual([]);
  } finally {
    service.close();
    db.close();
  }
});

test('手动列表独立编辑可清空；仅新增纯手动项默认启用，不访问密钥或干扰远程开关', async () => {
  const { db, service, fetchModels, repo, vault, notify } = setup();
  try {
    fetchModels.mockResolvedValue([
      { id: 'a', name: '远程 A' },
      { id: 'b', name: '远程 B' },
    ]);
    const id = service.save({
      ...compatible,
      modelIds: [],
      enabledModelIds: ['b'],
    });
    const official = service.save({ kind: 'deepseek', apiKey: 'test' });
    await Promise.all([service.refresh(id), service.refresh(official)]);
    const credential = repo.credential(id);
    const open = vi.spyOn(vault, 'open');
    const seal = vi.spyOn(vault, 'seal');
    notify.mockClear();
    fetchModels.mockClear();
    expect(() => service.setManualModels(official, ['local'])).toThrow(
      'invalid',
    );
    expect(() => service.setManualModels(id, Array(101).fill('x'))).toThrow(
      'invalid',
    );
    service.setManualModels(id, ['a', 'local', 'local']);
    expect(notify).toHaveBeenCalledOnce();
    expect(repo.models(id)).toMatchObject([
      {
        id: 'a',
        name: '远程 A',
        manual: true,
        source: 'remote',
        enabled: false,
      },
      { id: 'b', manual: false, enabled: true },
      { id: 'local', manual: true, source: null, enabled: true },
    ]);
    service.setModelEnabled(id, 'local', false);
    service.setManualModels(id, ['local']);
    expect(service.enabledModelIds(id)).toEqual(['b']);
    service.setManualModels(id, []);
    expect(repo.models(id)).toMatchObject([
      { id: 'a', manual: false, source: 'remote', enabled: false },
      { id: 'b', manual: false, source: 'remote', enabled: true },
    ]);
    expect(open).not.toHaveBeenCalled();
    expect(seal).not.toHaveBeenCalled();
    expect(repo.credential(id)).toEqual(credential);
    expect(fetchModels).not.toHaveBeenCalled();
  } finally {
    service.close();
    db.close();
  }
});

test('批量启停支持 5000 远程加 100 手动项，失败不提交，成功仅通知一次', async () => {
  const { db, service, fetchModels, notify } = setup();
  try {
    const remote = Array.from({ length: 5000 }, (_, i) => `remote-${i}`);
    const manual = Array.from({ length: 100 }, (_, i) => `local-${i}`);
    const all = [...remote, ...manual];
    fetchModels.mockResolvedValue(remote.map((id) => ({ id, name: id })));
    const input = { ...compatible, modelIds: manual, enabledModelIds: all };
    expect(() =>
      service.save({ ...input, enabledModelIds: [...all, 'overflow'] }),
    ).toThrow('invalid');
    const id = service.save(input);
    await service.refresh(id);
    notify.mockClear();
    expect(() =>
      service.enableModels(id, ['local-0', 'unknown'], false),
    ).toThrow('invalid');
    expect(() => service.enableModels(id, [...all, 'local-0'], false)).toThrow(
      'invalid',
    );
    db.exec(`CREATE TEMP TRIGGER fail_batch BEFORE UPDATE ON provider_model_preferences
      WHEN NEW.model_id='remote-1' BEGIN SELECT RAISE(ABORT,'中断写入'); END`);
    expect(() => service.enableModels(id, all, false)).toThrow('中断写入');
    db.exec('DROP TRIGGER fail_batch');
    expect(notify).not.toHaveBeenCalled();
    expect(service.enabledModelIds(id)).toHaveLength(all.length);
    service.enableModels(id, all, false);
    expect(notify).toHaveBeenCalledOnce();
    expect(service.enabledModelIds(id)).toEqual([]);
    service.enableModels(id, ['remote-1', 'local-0', 'local-0'], true);
    expect(service.enabledModelIds(id)).toEqual(['local-0', 'remote-1']);
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    service.close();
    db.close();
  }
});

test('模型桥接返回保存 ID，探测仅允许已启用的已知模型，凭据由主进程提供', async () => {
  const { db, service, fetchModels } = setup();
  const worker = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    postMessage: vi.fn(),
  });
  const probes = vi.fn();
  worker.postMessage.mockImplementation((raw) => {
    const cmd = workerCommand.parse(raw);
    if (cmd.type === 'close') worker.emit('exit');
    if (cmd.type === 'ping')
      worker.emit('message', { type: 'pong', requestId: cmd.requestId });
    if (cmd.type === 'chat-probe') {
      probes(cmd);
      worker.emit('message', {
        type: 'chat-result',
        requestId: cmd.requestId,
        value: cmd.modelId === 'remote',
      });
    }
  });
  const host = new Host(() => {
    queueMicrotask(() => worker.emit('message', { type: 'ready' }));
    return worker;
  }, vi.fn());
  const handle = controller(dispatch(new Settings(db), host, service));
  const expose = vi.fn();
  vi.doMock('electron', () => ({
    ipcRenderer: { invoke: (_: string, raw: unknown) => handle(true, raw) },
    contextBridge: { exposeInMainWorld: expose },
  }));
  try {
    await import('../../src/preload/index');
    const api: Bridge = expose.mock.calls[0]?.[1];
    const models = [
      { id: 'remote', name: '远程', reportedVision: true },
      { id: 'unchecked', name: '未勾选', reportedVision: true },
    ];
    fetchModels.mockResolvedValue(models);
    await expect(api.models.discover(connection)).resolves.toEqual({
      state: 'ready',
      models,
    });
    const input = { ...compatible, modelIds: [], enabledModelIds: ['remote'] };
    await expect(api.models.test(input)).resolves.toBe('ready');
    const id = await api.models.save(input);
    await service.refresh(id);
    expect((await api.models.get()).providers[0]?.id).toBe(id);
    await expect(api.models.probe(id, 'remote')).resolves.toBe(true);
    expect(probes).toHaveBeenCalledExactlyOnceWith({
      type: 'chat-probe',
      requestId: expect.any(String),
      modelId: 'remote',
      provider: {
        id,
        kind: connection.kind,
        key: connection.apiKey,
        baseUrl: 'https://gateway.example/v1',
        visionModels: ['remote'],
      },
    });
    await expect(api.models.probe(id, 'unchecked')).rejects.toThrow('invalid');
    await api.models.enableModels(id, ['remote'], false);
    await expect(api.models.probe(id, 'remote')).rejects.toThrow('invalid');
    await expect(api.models.probe(id, 'unknown')).rejects.toThrow('invalid');
    expect(
      await handle(true, {
        op: 'models.probe',
        requestId: crypto.randomUUID(),
        params: { id, modelId: 'remote', key: 'injected' },
      }),
    ).toMatchObject({ ok: false, error: 'invalid' });
    expect(probes).toHaveBeenCalledOnce();
    await api.models.setManualModels(id, ['local']);
    await api.models.setModelVision(id, 'local', true);
    await expect(api.models.probe(id, 'local')).resolves.toBe(false);
    expect(probes.mock.lastCall?.[0]).toMatchObject({
      modelId: 'local',
      provider: { visionModels: ['local'] },
    });
  } finally {
    vi.doUnmock('electron');
    await host.close();
    service.close();
    db.close();
  }
});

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
  first.fetchModels.mockResolvedValue([
    { id: 'remote', name: '远程模型', reportedVision: true },
  ]);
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
      models: [{ id: 'local' }, { id: 'remote', reportedVision: true }],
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

test('无密钥网关同名手动项保留图片设置，换地址重新勾选不继承旧能力', async () => {
  const { db, service, fetchModels } = setup();
  try {
    const input = {
      ...compatible,
      apiKey: null,
      modelIds: [],
      enabledModelIds: ['auto', 'forced'],
    };
    fetchModels.mockResolvedValue([
      { id: 'auto', name: '自动', reportedVision: true },
      { id: 'forced', name: '强制', reportedVision: false },
    ]);
    const id = service.save(input);
    await service.refresh(id);
    service.setModelVision(id, 'forced', true);
    service.setManualModels(id, input.enabledModelIds);
    const vision = async () => (await service.forChat(id, 'auto')).visionModels;
    expect(await vision()).toEqual(['auto', 'forced']);

    fetchModels.mockRejectedValue(new ModelFailure('manual'));
    service.save({
      ...input,
      id,
      baseUrl: 'https://new.example/v1',
      modelIds: input.enabledModelIds,
    });
    await service.refresh(id);
    expect(service.enabledModelIds(id)).toEqual(['auto', 'forced']);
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
