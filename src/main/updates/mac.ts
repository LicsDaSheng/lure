import { execFile } from 'node:child_process';
import { access, constants, mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Update } from './github';

const execute = promisify(execFile);
function run(file: string, args: string[]) {
  return execute(file, args, { timeout: 120_000 });
}

async function copyBundle(image: string, destination: string) {
  const mount = await mkdtemp(join(tmpdir(), 'lure-dmg-'));
  try {
    await run('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-noautoopen',
      '-mountpoint',
      mount,
      image,
    ]);
    try {
      await run('/usr/bin/ditto', [join(mount, 'Lure.app'), destination]);
    } finally {
      await run('/usr/bin/hdiutil', ['detach', mount]);
    }
  } finally {
    // 卸载失败时绝不递归删除挂载点。
    await rmdir(mount).catch(() => {});
  }
}

// 发布的 DMG 使用 ad-hoc 签名，不能用依赖跨版本签名身份的 Squirrel.Mac。
// 发布来源由固定 GitHub 仓库及安装包摘要约束，codesign 仅检查应用标识和包的完整性。
export async function replaceMacApp(update: Update, executable: string) {
  const current = dirname(dirname(dirname(executable)));
  if (
    !current.endsWith('.app') ||
    executable !== join(current, 'Contents/MacOS/Lure')
  )
    throw Error('无法定位当前 Lure.app');
  const stage = await mkdtemp(join(dirname(current), '.lure-update-'));
  const next = join(stage, 'Lure.app');
  try {
    await copyBundle(update.file, next);
    await access(join(next, 'Contents/MacOS/Lure'), constants.X_OK);
    await run('/usr/bin/codesign', [
      '--verify',
      '--deep',
      '--strict',
      '-R',
      '=identifier "app.lure.desktop"',
      next,
    ]);
    const { stdout } = await run('/usr/bin/plutil', [
      '-extract',
      'CFBundleShortVersionString',
      'raw',
      '-o',
      '-',
      join(next, 'Contents/Info.plist'),
    ]);
    if (stdout.trim() !== update.version) throw Error('应用版本不匹配');
    // 在同一文件系统原子交换，避免覆盖运行中的文件或留下半个应用。
    await run(join(current, 'Contents/Resources/lure-swap'), [current, next]);
  } finally {
    // Electron 的 fs 将 .asar 视为虚拟目录，不能递归删除。只清理这次创建的临时目录。
    await run('/bin/rm', ['-rf', stage]).catch(() =>
      console.warn('清理更新临时目录失败'),
    );
  }
}
