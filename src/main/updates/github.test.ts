import { createHash } from 'node:crypto';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { temp } from '../../../tests/fixtures/temp';
import { downloadLatest, installerTarget, verified } from './github';

const body = 'Lure installer';
const sha256 = createHash('sha256').update(body).digest('hex');
const target = 'macos-arm64.dmg';
const name = `Lure-0.10.0-${target}`;
const asset = {
  name,
  state: 'uploaded',
  size: body.length,
  digest: `sha256:${sha256}`,
  browser_download_url: 'https://example.org/untrusted',
};
const release = {
  tag_name: 'v0.10.0',
  prerelease: false,
  draft: false,
  assets: [asset],
};
let dir: string;
const request = vi.fn<typeof fetch>();
const check = (version = '0.9.1') =>
  downloadLatest(version, target, dir, new AbortController().signal, request);

beforeEach(() => {
  dir = temp();
  request.mockReset();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

test('只选择现有发布流水线支持的架构', () => {
  expect(installerTarget('darwin', 'arm64')).toBe(target);
  expect(installerTarget('darwin', 'x64')).toBe('macos-x64.dmg');
  expect(installerTarget('win32', 'x64')).toBe('windows-x64.exe');
  expect(installerTarget('win32', 'arm64')).toBeUndefined();
  expect(installerTarget('linux', 'x64')).toBeUndefined();
});

test.each([
  { draft: true },
  { prerelease: true },
  { tag_name: '0.10.0-beta.1' },
  { tag_name: '0.9.1' },
  { tag_name: 'v0.8.9' },
  { tag_name: '../0.10.0' },
  { assets: [{ ...asset, state: 'open' }] },
  { assets: [{ ...asset, name: 'Lure-0.10.0-macos-x64.dmg' }] },
])('不下载非正式新版或没有当前架构安装包的 Release：%o', async (change) => {
  request.mockResolvedValueOnce(Response.json({ ...release, ...change }));
  await expect(check()).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledTimes(1);
});

test('按数字比较版本并从固定仓库下载，复用已校验的缓存，升级后清理', async () => {
  request
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(new Response(body))
    .mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(Response.json(release));
  const update = await check();
  expect(update).toEqual({
    version: '0.10.0',
    file: join(dir, name),
    size: body.length,
    sha256,
  });
  expect(await readFile(join(dir, name), 'utf8')).toBe(body);
  expect(await check()).toEqual(update);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    'https://api.github.com/repos/LicsDaSheng/lure/releases/latest',
    `https://github.com/LicsDaSheng/lure/releases/download/v0.10.0/${name}`,
    'https://api.github.com/repos/LicsDaSheng/lure/releases/latest',
  ]);
  await check('0.10.0');
  expect(await readdir(dir)).toEqual([]);
});

test('无 v 标签且资产没有 digest 时严格匹配 SHA256SUMS；被篡改的缓存不可信', async () => {
  await writeFile(join(dir, name), body.toUpperCase());
  const metadata = {
    ...release,
    tag_name: '0.10.0',
    assets: [{ ...asset, digest: null }],
  };
  request
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(
      new Response(`${'0'.repeat(64)}  ${name}.blockmap\n${sha256}  ${name}\n`),
    )
    .mockResolvedValueOnce(new Response(body));
  const update = await check();
  if (!update) throw Error('缺少更新');
  expect(request.mock.calls[1]?.[0]).toMatch(/\/0\.10\.0\/SHA256SUMS$/);
  expect(await verified(update)).toBe(true);
  await writeFile(update.file, body.toUpperCase());
  expect(await verified(update)).toBe(false);
});

test.each([body.toUpperCase(), body.slice(1), `${body}!`])(
  '拒绝损坏的安装包且不保留半成品：%s',
  async (content) => {
    await writeFile(join(dir, `${name}.part`), 'interrupted');
    request
      .mockResolvedValueOnce(Response.json(release))
      .mockResolvedValueOnce(new Response(content));
    await expect(check()).rejects.toThrow('安装包');
    expect(await readdir(dir)).toEqual([]);
  },
);

test('没有对应文件的校验值时不下载', async () => {
  request
    .mockResolvedValueOnce(
      Response.json({ ...release, assets: [{ ...asset, digest: null }] }),
    )
    .mockResolvedValueOnce(new Response(`${sha256}  ${name}.blockmap\n`));
  await expect(check()).rejects.toThrow('校验值');
  expect(request).toHaveBeenCalledTimes(2);
});
