import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';

test('macOS 打包应用使用 Lure 图标而不是 Electron 默认图标', () => {
  const binary = process.env.LURE_BINARY;
  if (!binary || process.platform !== 'darwin') {
    return test.skip(true, '仅验证通过 LURE_BINARY 指定的 macOS 打包应用');
  }

  const contents = dirname(dirname(binary));
  const icon = execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleIconFile', join(contents, 'Info.plist')],
    { encoding: 'utf8' },
  ).trim();
  expect(icon).toBe('icon.icns');
  const resource = readFileSync(join(contents, 'Resources', icon));
  expect(resource.toString('ascii', 0, 4)).toBe('icns');
});
