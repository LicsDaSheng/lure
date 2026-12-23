import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// 在签名之前打入通用二进制，客户端无需安装 Xcode 或其他运行时。
export default function afterPack({
  electronPlatformName,
  packager,
  appOutDir,
}) {
  if (electronPlatformName !== 'darwin') return;
  execFileSync('/usr/bin/xcrun', [
    'clang',
    '-arch',
    'arm64',
    '-arch',
    'x86_64',
    '-mmacosx-version-min=12.0',
    join(import.meta.dirname, 'swap-app.c'),
    '-o',
    join(packager.getResourcesDir(appOutDir), 'lure-swap'),
  ]);
}
