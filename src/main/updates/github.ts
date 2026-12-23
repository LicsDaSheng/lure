import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReadableStream } from 'node:stream/web';
import { z } from 'zod';

const repo = 'LicsDaSheng/lure';
const stable = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const compare = new Intl.Collator('en', { numeric: true }).compare;
const cachedInstaller =
  /^Lure-\d+\.\d+\.\d+-(windows-x64\.exe|macos-(arm64|x64)\.dmg)(\.part)?$/;
const release = z.object({
  tag_name: z.string().max(64),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(
    z.object({
      name: z.string(),
      state: z.string(),
      size: z.number().int(),
      digest: z.string().nullish(),
    }),
  ),
});

export function installerTarget(platform: string, arch: string) {
  if (platform === 'win32' && arch === 'x64') return 'windows-x64.exe';
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64'))
    return `macos-${arch}.dmg` as const;
}

export type Update = {
  version: string;
  file: string;
  size: number;
  sha256: string;
};

export async function verified(update: Update, signal?: AbortSignal) {
  const file = await lstat(update.file).catch(() => undefined);
  if (!file?.isFile() || file.size !== update.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(update.file, { signal }))
    hash.update(chunk);
  return hash.digest('hex') === update.sha256;
}

async function saveDownload(
  body: ReadableStream<Uint8Array>,
  update: Update,
  signal: AbortSignal,
) {
  async function* chunks() {
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of body) {
      bytes += chunk.length;
      if (bytes > update.size) throw Error('安装包大小异常');
      hash.update(chunk);
      yield chunk;
    }
    if (bytes !== update.size || hash.digest('hex') !== update.sha256)
      throw Error('安装包校验失败');
  }
  const partial = `${update.file}.part`;
  try {
    await writeFile(partial, chunks(), { flag: 'wx', mode: 0o600, signal });
    await rename(partial, update.file);
  } finally {
    await rm(partial, { force: true });
  }
}

export async function downloadLatest(
  current: string,
  target: NonNullable<ReturnType<typeof installerTarget>>,
  directory: string,
  signal: AbortSignal,
  request = fetch,
): Promise<Update | undefined> {
  async function get(url: string, timeout = 30_000) {
    const response = await request(url, {
      headers: { 'User-Agent': `Lure/${current}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error(`GitHub HTTP ${response.status}`);
    }
    return response;
  }
  const response = await get(
    `https://api.github.com/repos/${repo}/releases/latest`,
  );
  const data = release.parse(await response.json());
  const version = stable.exec(data.tag_name)?.[1];
  const installed = stable.exec(current)?.[1];
  if (data.draft || data.prerelease || !version || !installed) return;
  const name = `Lure-${version}-${target}`;
  const newer = compare(version, installed) > 0;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(directory)) {
    if (cachedInstaller.test(entry) && (!newer || entry !== name))
      await rm(join(directory, entry), { force: true });
  }
  if (!newer) return;
  const asset = data.assets.find(
    (item) => item.name === name && item.state === 'uploaded',
  );
  if (!asset || asset.size <= 0 || asset.size > 2 ** 31) return;

  // 只从固定仓库下载，不执行 Release 提供的任意 URL。旧资产没有 digest 时使用发布流水线的校验清单。
  const base = `https://github.com/${repo}/releases/download/${data.tag_name}`;
  let digest = asset.digest;
  if (digest == null) {
    const sums = await (await get(`${base}/SHA256SUMS`)).text();
    const line = sums
      .split(/\r?\n/)
      .find((line) => line.slice(64) === `  ${name}`);
    digest = `sha256:${line?.slice(0, 64)}`;
  }
  if (!/^sha256:[\da-f]{64}$/.test(digest)) throw Error('缺少有效的更新校验值');
  const file = join(directory, name);
  const update = { version, file, size: asset.size, sha256: digest.slice(7) };
  if (await verified(update, signal)) return update;
  const download = await get(`${base}/${name}`, 30 * 60_000);
  if (!download.body) throw Error('安装包为空');
  await saveDownload(
    download.body as ReadableStream<Uint8Array>,
    update,
    signal,
  );
  return update;
}
