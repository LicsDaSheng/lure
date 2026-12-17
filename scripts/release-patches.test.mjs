import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { makePatch, selectBase } from './release-patches.mjs';

const win = 'windows-x64.exe';
const mac = 'macos-arm64.dmg';
function release(tag, target = win) {
  return {
    tag_name: tag,
    assets: [
      { name: `Lure-${tag.replace(/^v/, '')}-${target}`, state: 'uploaded' },
    ],
  };
}

it('针对每个架构选用更早的最高正式版本，忽略同版、草稿和预发布', () => {
  const releases = [
    release('v0.10.0'),
    release('0.9.0'),
    release('0.12.0'),
    release('0.20.0'),
    release('v0.10.1', mac),
    { ...release('0.11.0'), draft: true },
    { ...release('0.11.1'), prerelease: true },
  ];
  expect(selectBase(releases, '0.12.0', win)?.tag).toBe('v0.10.0');
  expect(selectBase(releases, '0.12.0', mac)?.tag).toBe('v0.10.1');
  expect(selectBase(releases, '0.12.0', 'macos-x64.dmg')).toBeUndefined();
  expect(selectBase(releases, '0.12.0', win, '0.9.0')?.tag).toBe('0.9.0');
  expect(() => selectBase(releases, '0.12.0', mac, '0.9.0')).toThrow();
  expect(() => selectBase(releases, '0.12.0', win, '0.20.0')).toThrow();
});

it.skipIf(
  spawnSync('zstd', ['--version']).status !== 0 || process.platform === 'win32',
)('使用真实 zstd 补丁还原安装包', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lure-verify-'));
  try {
    const original = randomBytes(256 * 1024);
    const updated = Buffer.concat([original, Buffer.from('new version')]);
    const old = join(dir, 'old.exe');
    const next = join(dir, 'new.exe');
    const restored = join(dir, 'restored.exe');
    const patch = join(dir, 'test.patch.zst');
    writeFileSync(old, original);
    writeFileSync(next, updated);
    makePatch(old, next, patch, restored);
    expect(readFileSync(restored).equals(updated)).toBe(true);
    expect(readFileSync(patch).length).toBeLessThan(updated.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
