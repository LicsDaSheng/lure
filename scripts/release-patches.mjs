import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const targets = ['windows-x64.exe', 'macos-arm64.dmg', 'macos-x64.dmg'];
export const stable = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const compare = new Intl.Collator('en', { numeric: true }).compare;

// Match published assets, not Git tags: older releases may have a different
// naming scheme or may not have shipped every CPU architecture.
export function selectBase(releases, version, target, requested) {
  let best;
  for (const release of releases) {
    const tag = release.tag_name;
    if (release.draft || release.prerelease || (requested && requested !== tag))
      continue;
    const base = stable.exec(tag)?.[1];
    if (
      !base ||
      compare(base, version) >= 0 ||
      (best && compare(base, best.version) <= 0)
    )
      continue;
    // 版本对比用上一个正式版，不受各平台补丁基线是否可用的影响。
    if (!target) {
      best = { tag, version: base };
      continue;
    }
    const name = `Lure-${base}-${target}`;
    const asset = release.assets.find(
      (item) => item.name === name && item.state === 'uploaded',
    );
    if (asset) best = { tag, version: base, asset };
  }
  if (!best && requested)
    throw Error(`指定基线必须是较早的正式 Release，且包含 ${target}`);
  return best;
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function makePatch(previous, installer, patch, restored) {
  const options = ['-q', `--patch-from=${previous}`];
  execFileSync('zstd', [
    ...options,
    '--long=29',
    '-10',
    installer,
    '-o',
    patch,
  ]);
  execFileSync('zstd', [...options, '-d', '-M1024MB', patch, '-o', restored]);
  execFileSync('cmp', [installer, restored]);
}

async function bundle(releases, scratch) {
  const {
    VERSION: version,
    BASE_TAG: requested,
    GITHUB_REPOSITORY: repo,
  } = process.env;
  if (!stable.test(version) || version.startsWith('v') || !repo)
    throw Error('无效的构建参数');
  await mkdir('updates');
  const checksums = [];
  for (const target of targets) {
    const name = `Lure-${version}-${target}`;
    const installer = join('installers', name);
    for (const suffix of ['', '.blockmap']) {
      checksums.push(`${await sha256(installer + suffix)}  ${name}${suffix}`);
    }
    const base = selectBase(releases, version, target, requested);
    if (!base) {
      console.log(`::notice::${target} 无匹配的历史安装包，本次不生成差分补丁`);
      continue;
    }
    const previous = join(scratch, base.asset.name);
    execFileSync(
      'gh',
      [
        'release',
        'download',
        base.tag,
        '--repo',
        repo,
        '--pattern',
        base.asset.name,
        '--dir',
        scratch,
      ],
      { stdio: 'inherit' },
    );
    const digest = await sha256(previous);
    if (base.asset.digest && base.asset.digest !== `sha256:${digest}`)
      throw Error(`基线校验失败：${base.asset.name}`);
    const patchName = `Lure-${base.version}-to-${version}-${target}.patch.zst`;
    const patch = join('updates', patchName);
    makePatch(previous, installer, patch, join(scratch, name));
    checksums.push(`${await sha256(patch)}  ${patchName}`);
    console.log(`已验证 ${patchName}，基线 SHA-256: ${digest}`);
  }
  await writeFile('updates/SHA256SUMS', `${checksums.join('\n')}\n`);
}

if (process.argv[1] === import.meta.filename) {
  const pages = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const scratch = await mkdtemp(join(tmpdir(), 'lure-patches-'));
  try {
    await bundle(pages.flat(), scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
