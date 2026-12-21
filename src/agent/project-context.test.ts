import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { temp } from '../../tests/fixtures/temp';
import {
  loadGlobalInstructions,
  loadProjectInstructions,
} from './project-context';

let home: string;
let project: string;
beforeEach(() => {
  home = temp();
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home);
  project = join(home, 'project');
  mkdirSync(project);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

test('只加载固定的全局文件和项目根目录，不搜索父目录、子目录或开发数据目录', async () => {
  mkdirSync(join(project, 'src'));
  mkdirSync(join(home, '.lure-dev'));
  writeFileSync(join(home, '.lure-dev', 'SYSTEM.md'), '开发目录');
  writeFileSync(join(home, 'AGENTS.md'), '父目录');
  writeFileSync(join(project, 'SYSTEM.md'), '非全局');
  writeFileSync(join(project, 'src', 'AGENTS.md'), '子目录');
  expect(await loadGlobalInstructions()).toBeUndefined();
  expect(await loadProjectInstructions(project)).toBeUndefined();
  mkdirSync(join(home, '.lure'));
  const system = join(home, '.lure', 'SYSTEM.md');
  writeFileSync(system, '\uFEFF全局规则');
  const global = `<global_instructions path="${system}">\n全局规则\n</global_instructions>`;
  const agents = join(project, 'AGENTS.md');
  writeFileSync(agents, '\uFEFF  # 标题\r\n');
  expect(await loadGlobalInstructions()).toBe(global);
  expect(await loadProjectInstructions(project)).toBe(
    `<project_instructions path="${agents}">\n  # 标题\r\n\n</project_instructions>`,
  );
});

test('项目补充指令独立加载，内容相同不重复，修改或删除后不沿用旧内容', async () => {
  mkdirSync(join(project, '.pi'));
  const append = join(project, '.pi', 'APPEND_SYSTEM.md');
  const load = () => loadGlobalInstructions(undefined, project);
  writeFileSync(append, '\uFEFF补充规则');
  expect(await load()).toBe(
    `<global_instructions path="${append}">\n补充规则\n</global_instructions>`,
  );
  expect(await loadGlobalInstructions()).toBeUndefined();
  mkdirSync(join(home, '.lure'));
  writeFileSync(join(home, '.lure', 'SYSTEM.md'), '补充规则');
  const global = await loadGlobalInstructions();
  expect(await load()).toBe(global);
  writeFileSync(append, '更新规则');
  expect(await load()).toMatch(/补充规则.*更新规则/s);
  writeFileSync(append, '');
  expect(await load()).toBe(global);
  rmSync(append);
  expect(await load()).toBe(global);
});

test('同目录只取优先级最高的可读文件，空 override 也能屏蔽其他文件', async () => {
  writeFileSync(join(project, 'CLAUDE.md'), '兼容规则');
  writeFileSync(join(project, 'AGENTS.md'), '项目规则');
  const override = join(project, 'AGENTS.override.md');
  writeFileSync(override, '覆盖规则');
  expect(await loadProjectInstructions(project)).toBe(
    `<project_instructions path="${override}">\n覆盖规则\n</project_instructions>`,
  );
  writeFileSync(override, '\uFEFF');
  expect(await loadProjectInstructions(project)).toBeUndefined();
  rmSync(override);
  mkdirSync(override);
  expect(await loadProjectInstructions(project)).toContain('项目规则');
  rmSync(join(project, 'AGENTS.md'));
  expect(await loadProjectInstructions(project)).toContain('兼容规则');
});

test('并行读取不同项目时隔离规则，兼容大写扩展名', async () => {
  const other = join(home, 'other&project');
  mkdirSync(other);
  writeFileSync(join(project, 'AGENTS.MD'), '规则 A');
  writeFileSync(join(other, 'CLAUDE.MD'), '规则 B');
  const [a, b] = await Promise.all([
    loadProjectInstructions(project),
    loadProjectInstructions(other),
  ]);
  expect(a).toContain('规则 A');
  expect(a).not.toContain('规则 B');
  expect(b).toContain('other&amp;project');
  expect(b).toContain('规则 B');
  expect(b).not.toContain('规则 A');
});

test('项目补充规则标注目标机器上的绝对路径，规则读取断线不能按缺失文件忽略', async () => {
  const { NodeExecutionEnv } = await import(
    '@earendil-works/pi-durable/env/node'
  );
  const { err, FileError } = await import('@earendil-works/pi-durable/env');
  const { RemoteError } = await import('@earendil-works/pi-env');
  const env = new NodeExecutionEnv({ cwd: project });
  mkdirSync(join(project, '.pi'));
  const append = join(project, '.pi', 'APPEND_SYSTEM.md');
  writeFileSync(append, '目标补充指令');
  expect(await loadGlobalInstructions(undefined, project, env)).toContain(
    `path="${append}"`,
  );
  const cause = new RemoteError({
    lost: true,
    message: '连接中断',
    code: 'spawn_error',
  });
  vi.spyOn(env, 'fileInfo').mockResolvedValueOnce(
    err(new FileError('unknown', '连接中断', project, cause)),
  );
  await expect(
    loadProjectInstructions(project, undefined, env),
  ).rejects.toThrow('连接中断');
});
