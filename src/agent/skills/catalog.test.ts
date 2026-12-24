import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FileError } from '@earendil-works/pi-durable/env';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Machine } from '../../shared/environment';
import {
  maxSkillBytes,
  type SkillInfo,
  type SkillListing,
  type SkillRef,
  skillListing,
} from '../../shared/skills';
import { SkillCatalog } from './catalog';

let root: string;
let home: string;
let cwd: string;
let projectDir: string;
let machine: Machine;
let env: NodeExecutionEnv;
let catalog: SkillCatalog;
const all = { user: true, project: true, roam: true };
const project = { ...all, user: false };
const user = { ...all, project: false };

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lure-skills-')));
  home = join(root, 'home');
  cwd = join(root, 'repo', 'work', 'app');
  projectDir = join(cwd, '.lure', 'skills');
  await mkdir(home);
  await mkdir(cwd, { recursive: true });
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home);
  machine = {
    id: crypto.randomUUID(),
    name: '测试',
    host: 'local',
    home,
    revision: 1,
    platform: process.platform === 'win32' ? 'windows' : 'posix',
  };
  env = new NodeExecutionEnv({ cwd });
  catalog = new SkillCatalog();
});

afterEach(async () => {
  catalog.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function doc(body = '步骤', fields = '') {
  return `---\ndescription: 示例\n${fields}---\n${body}`;
}
async function put(path: string, text = doc()) {
  await mkdir(path, { recursive: true });
  const file = join(path, 'SKILL.md');
  await writeFile(file, text);
  return file;
}
function ready(listing: SkillListing) {
  expect(skillListing.parse(listing)).toEqual(listing);
  if (listing.status === 'failed') throw Error(listing.reason);
  return listing;
}
function ref({ id, name, source }: SkillInfo): SkillRef {
  return { id, name, source };
}
function first(listing: SkillListing) {
  const skill = ready(listing).skills[0];
  if (!skill) throw Error('未发现技能');
  return ref(skill);
}

it('识别最近的 worktree，按项目、用户与路径稳定去重，分别应用开关', async () => {
  const repo = join(root, 'repo');
  await mkdir(join(root, '.git'));
  await writeFile(join(repo, '.git'), 'gitdir: elsewhere');
  const chosen = await put(
    join(projectDir, 'a', 'selected'),
    doc('manual', 'name: shared\ndisable-model-invocation: true\n'),
  );
  await put(join(projectDir, 'z'), doc('lower', 'name: shared\n'));
  await put(join(cwd, '.pi', 'skills', 'pi'));
  await put(join(cwd, '.agents', 'skills', 'agents'));
  await put(join(dirname(cwd), '.agents', 'skills', 'parent'));
  await put(join(repo, '.agents', 'skills', 'repo'));
  await put(join(repo, '.lure', 'skills', 'wrong'));
  await put(join(root, '.agents', 'skills', 'outside'));
  await put(join(home, '.lure', 'skills', 'shared'));
  await put(join(home, '.config', 'pi', 'skills', 'roam'));
  await put(join(home, '.agents', 'skills', 'personal'));
  const listing = ready(await catalog.list(env, machine, all));
  expect(listing.skills.map((s) => s.name)).toEqual([
    'shared',
    'pi',
    'agents',
    'parent',
    'repo',
    'roam',
    'personal',
  ]);
  expect(listing.skills[0]).toMatchObject({
    source: 'project',
    path: chosen,
    manual: true,
  });
  expect(listing.skipped).toHaveLength(2);
  expect(listing.skipped.every((item) => item.reason.includes('同名'))).toBe(
    true,
  );
  expect(
    ready(
      await catalog.list(env, machine, { ...user, roam: false }),
    ).skills.map((s) => s.name),
  ).toEqual(['shared', 'personal']);
  expect(
    ready(await catalog.list(env, machine, project)).skills.every(
      (s) => s.source === 'project',
    ),
  ).toBe(true);
  expect(
    ready(await catalog.list(env, machine, { ...project, project: false }))
      .skills,
  ).toEqual([]);
});

it('四个兼容目录只受用户开关控制，不依赖 Roam，也不扫描项目下的同名目录', async () => {
  const folders = ['.claude', '.codex', '.dsh', '.hermes'];
  const paths: string[] = [];
  for (const folder of folders) {
    const name = folder.slice(1);
    paths.push(
      await put(join(home, folder, 'skills', 'group', name), doc(name)),
    );
    await put(join(cwd, folder, 'skills', `project-${name}`));
  }
  const policy = { ...all, roam: false };
  const { skills } = ready(await catalog.list(env, undefined, policy));
  expect(skills.map((item) => item.path)).toEqual(paths);
  expect(skills.every((item) => item.source === 'user')).toBe(true);
  const refs = skills.map(ref);
  const expanded = await catalog.expand(env, undefined, policy, refs);
  expect(expanded.map((item) => item.body)).toEqual([
    'claude',
    'codex',
    'dsh',
    'hermes',
  ]);
  expect(ready(await catalog.list(env, undefined, project)).skills).toEqual([]);
  await expect(catalog.expand(env, undefined, project, refs)).rejects.toThrow(
    '技能已变化或不可用',
  );
});

it('兼容目录只使用执行机器的 home，同名时保留 ~/.agents 的优先级', async () => {
  const remote = { ...machine, home: join(root, 'remote') };
  await put(join(home, '.claude', 'skills', 'client-only'));
  const primary = await put(join(remote.home, '.agents', 'skills', 'review'));
  const other = await put(join(remote.home, '.codex', 'skills', 'review'));
  const nested = await put(
    join(remote.home, '.hermes', 'skills', 'group', 'remote-only'),
  );
  const listing = ready(
    await catalog.list(env, remote, { ...user, roam: false }),
  );
  expect(listing.skills.map((item) => item.path)).toEqual([primary, nested]);
  expect(listing.skipped).toMatchObject([
    { source: 'user', path: other, reason: expect.stringContaining('同名') },
  ]);
});

it('无 Git 时只找 cwd；即便 home 是 Git 根，~/.agents 也只属于用户', async () => {
  await put(join(dirname(cwd), '.agents', 'skills', 'not-in-repo'));
  await put(join(projectDir, 'local'));
  expect(
    ready(await catalog.list(env, undefined, project)).skills.map(
      (s) => s.name,
    ),
  ).toEqual(['local']);
  await mkdir(join(home, '.git'));
  await put(join(home, '.agents', 'skills', 'personal'));
  env.cwd = join(home, 'sub');
  await mkdir(env.cwd);
  expect(ready(await catalog.list(env, undefined, project)).skills).toEqual([]);
  expect(
    first(await catalog.list(env, undefined, { ...all, roam: false })),
  ).toMatchObject({ source: 'user', name: 'personal' });
});

it('工作目录为 home 时不会通过项目开关绕过用户目录限制', async () => {
  env.cwd = home;
  await put(join(home, '.lure', 'skills', 'my-skill'));
  await put(join(home, '.agents', 'skills', 'my-agent'));
  expect(ready(await catalog.list(env, machine, project)).skills).toEqual([]);
  const listing = ready(
    await catalog.list(env, machine, { ...all, roam: false }),
  );
  expect(listing.skills.map((item) => item.source)).toEqual(['user', 'user']);
});

it('只查找 SKILL.md，遇到无效标记也不深入，单项异常不影响同级技能', async () => {
  await put(join(projectDir, 'bad'), '无前言');
  await put(join(projectDir, 'bad', 'nested'));
  await put(join(projectDir, 'empty'), doc('  '));
  await put(join(projectDir, 'large'), doc('文'.repeat(12000)));
  await put(join(projectDir, 'valid'));
  await put(join(projectDir, '.hidden'));
  await put(join(projectDir, 'node_modules', 'ignored'));
  await put(join(projectDir, 'dir', 'SKILL.md', 'ignored'));
  await writeFile(join(projectDir, 'README.md'), doc());
  const { skills, skipped } = ready(await catalog.list(env, machine, project));
  expect(skills.map((s) => s.name)).toEqual(['valid']);
  expect(skipped).toHaveLength(4);
  expect(skipped.map((item) => item.reason).join(' ')).toContain('32 KiB');
});

it.skipIf(process.platform === 'win32')(
  '拒绝链接根目录、子目录和文件，发送前再检查路径替换',
  async () => {
    const external = join(root, 'outside');
    const file = await put(external);
    const path = await put(join(projectDir, 'ok'));
    await symlink(external, join(cwd, '.pi'));
    await put(join(external, 'skills', 'secret'));
    await symlink(external, join(projectDir, 'dir-link'));
    await mkdir(join(projectDir, 'file-link'));
    await symlink(file, join(projectDir, 'file-link', 'SKILL.md'));
    const open = vi.spyOn(env, 'openBinaryReader');
    const listing = ready(await catalog.list(env, machine, all));
    expect(listing.skills.map((s) => s.name)).toEqual(['ok']);
    expect(listing.skipped).toHaveLength(3);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      path,
      { noFollow: true },
      expect.anything(),
    );
    await rm(dirname(path), { recursive: true });
    await symlink(external, dirname(path));
    await expect(
      catalog.expand(env, machine, all, [first(listing)]),
    ).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
  },
);

it.skipIf(process.platform === 'win32')(
  '打开文件时父目录被替换为链接，不读取该句柄',
  async () => {
    const folder = join(projectDir, 'folder');
    await put(folder);
    const outside = join(root, 'outside');
    await put(outside);
    const open = env.openBinaryReader.bind(env);
    const read = vi.fn();
    vi.spyOn(env, 'openBinaryReader').mockImplementationOnce(
      async (...args) => {
        await rm(folder, { recursive: true });
        await symlink(outside, folder);
        const result = await open(...args);
        if (result.ok) result.value.read = read;
        return result;
      },
    );
    const listing = ready(await catalog.list(env, machine, project));
    expect(listing.skills).toEqual([]);
    expect(listing.skipped[0]?.reason).toContain('链接');
    expect(read).not.toHaveBeenCalled();
  },
);

it.skipIf(process.platform === 'win32')(
  '跳过特殊文件 SKILL.md，不读取且不继续向下扫描',
  async () => {
    const dir = join(projectDir, 's');
    await put(join(dir, 'nested'));
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.on('error', reject);
        server.listen(join(root, 'socket'), resolve);
      });
      await rename(join(root, 'socket'), join(dir, 'SKILL.md'));
      const open = vi.spyOn(env, 'openBinaryReader');
      const listing = ready(await catalog.list(env, machine, project));
      expect(listing.skills).toEqual([]);
      expect(listing.skipped).toHaveLength(1);
      expect(open).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  },
);

it('展开保留正文与选择顺序；伪造路径、错误身份、重复、禁用均失败', async () => {
  const body = '  命令\r\n';
  const path = await put(
    join(projectDir, 'a'),
    doc(body, 'disable-model-invocation: true\n'),
  );
  await put(join(projectDir, 'b'));
  const listing = ready(await catalog.list(env, machine, project));
  const a = first(listing);
  const refs = listing.skills.map(ref).reverse();
  const open = vi.spyOn(env, 'openBinaryReader');
  const expanded = await catalog.expand(env, machine, project, refs);
  expect(expanded.map((item) => item.skill.name)).toEqual(['b', 'a']);
  expect(expanded[1]).toEqual({
    skill: listing.skills[0],
    body,
    folder: dirname(path),
  });
  expect(open).toHaveBeenCalledTimes(2);
  for (const invalid of [
    [],
    [a, a],
    [{ ...a, path }],
    [{ ...a, id: 'bad' }],
    [{ ...a, name: 'b' }],
    [{ ...a, source: 'user' as const }],
  ]) {
    await expect(
      catalog.expand(env, machine, project, invalid),
    ).rejects.toThrow();
  }
  await expect(catalog.expand(env, machine, user, [a])).rejects.toThrow();
});

it('即使大小和时间戳相同也识别内容变化；跨连接、同名覆盖都须重新选择', async () => {
  const path = await put(join(home, '.lure', 'skills', 'demo'), doc('one'));
  const stamp = new Date(1700000000000);
  await utimes(path, stamp, stamp);
  const old = first(await catalog.list(env, machine, all));
  await expect(
    catalog.expand(env, { ...machine, revision: 2 }, all, [old]),
  ).rejects.toThrow();
  await writeFile(path, doc('two'));
  await utimes(path, stamp, stamp);
  await expect(catalog.expand(env, machine, all, [old])).rejects.toThrow();
  const fresh = first(await catalog.list(env, machine, all));
  expect(fresh.id).not.toEqual(old.id);
  await put(join(projectDir, 'demo'));
  await expect(catalog.expand(env, machine, all, [fresh])).rejects.toThrow();
});

it('按文件 UTF-8 字节总量和选择数量限制，不截断或部分展开', async () => {
  const full = doc('x'.repeat(maxSkillBytes - Buffer.byteLength(doc(''))));
  for (const dir of ['a', 'b', 'c', 'd', 'e'])
    await put(join(projectDir, dir), full);
  const refs = ready(await catalog.list(env, machine, project)).skills.map(ref);
  await expect(
    catalog.expand(env, machine, project, refs.slice(0, 2)),
  ).resolves.toHaveLength(2);
  await expect(
    catalog.expand(env, machine, project, refs.slice(0, 3)),
  ).rejects.toThrow('64 KiB');
  await expect(catalog.expand(env, machine, project, refs)).rejects.toThrow(
    '引用',
  );
});

it('合并并发读取，单请求取消不影响其他读者；短缓存隔离，支持刷新', async () => {
  await put(join(projectDir, 'cached'));
  const open = vi.spyOn(env, 'openBinaryReader');
  const cancel = new AbortController();
  const one = catalog.list(env, machine, all, cancel.signal);
  const two = catalog.list(env, machine, all);
  cancel.abort();
  expect(await one).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('取消'),
  });
  const cached = first(await two);
  expect(first(await catalog.list(env, machine, all))).toEqual(cached);
  expect(open).toHaveBeenCalledTimes(1);
  for (const other of [
    { ...machine, id: crypto.randomUUID() },
    { ...machine, revision: 2 },
    { ...machine, home: root },
  ]) {
    expect(first(await catalog.list(env, other, all)).id).not.toEqual(
      cached.id,
    );
  }
  expect(open).toHaveBeenCalledTimes(4);
  await catalog.list(env, machine, all, undefined, true);
  expect(open).toHaveBeenCalledTimes(5);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000);
  await catalog.list(env, machine, all);
  expect(open).toHaveBeenCalledTimes(6);
});

it('单个权限错误可跳过，断线整体失败且刷新失败不会退回旧列表', async () => {
  await put(join(projectDir, 'first'));
  await put(join(projectDir, 'next'));
  const open = vi.spyOn(env, 'openBinaryReader');
  open.mockResolvedValueOnce({
    ok: false,
    error: new FileError('permission_denied', 'denied'),
  });
  const partial = ready(await catalog.list(env, machine, project));
  expect(partial.skills).toHaveLength(1);
  expect(partial.skipped[0]?.reason).toContain('权限');
  open.mockResolvedValueOnce({
    ok: false,
    error: new FileError('unknown', 'disconnected'),
  });
  expect(
    await catalog.list(env, machine, project, undefined, true),
  ).toMatchObject({ status: 'failed' });
  expect(ready(await catalog.list(env, machine, project)).skills).toHaveLength(
    2,
  );
});

it('一台 SSH 机器断开只失效自己的缓存和在途扫描', async () => {
  await put(join(projectDir, 'first'));
  const other = { ...machine, id: crypto.randomUUID() };
  const open = vi.spyOn(env, 'openBinaryReader');
  const pending = catalog.list(env, machine, project);
  const unaffected = catalog.list(env, other, project);
  catalog.close(machine.id);
  expect((await pending).status).toBe('failed');
  expect(first(await unaffected).name).toBe('first');
  await catalog.list(env, machine, project);
  catalog.close(machine.id);
  open.mockClear();
  await catalog.list(env, other, project);
  expect(open).not.toHaveBeenCalled();
  await catalog.list(env, machine, project);
  expect(open).toHaveBeenCalledOnce();
});

it('超时或关闭中断不响应取消的扫描，允许再次使用', async () => {
  vi.useFakeTimers();
  const canonical = vi
    .spyOn(env, 'canonicalPath')
    .mockImplementation(() => new Promise(() => {}));
  const timed = catalog.list(env, machine, project);
  await vi.advanceTimersByTimeAsync(11000);
  expect(await timed).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('超时'),
  });
  const pending = catalog.list(env, machine, project);
  catalog.close();
  catalog.close();
  expect(await pending).toMatchObject({ status: 'failed' });
  canonical.mockRestore();
  vi.useRealTimers();
  expect(ready(await catalog.list(env, machine, project)).skills).toEqual([]);
});
