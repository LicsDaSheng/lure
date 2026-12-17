import { defineConfig } from 'vitest/config';
import { temp } from './tests/fixtures/temp';
export default defineConfig({
  test: {
    // 不将开发者的 ~/.lure/SYSTEM.md 写入测试会话或发给模拟网关。
    env: { [process.platform === 'win32' ? 'USERPROFILE' : 'HOME']: temp() },
    include: [
      'src/**/*.test.ts?(x)',
      'plugins/**/*.test.ts?(x)',
      'tests/integration/**/*.test.ts',
      'scripts/**/*.test.mjs',
    ],
    coverage: {
      include: ['src/**/*.ts', 'src/**/*.tsx', 'plugins/**/*.ts?(x)'],
      exclude: ['**/*.d.ts', '**/*.test.*'],
    },
  },
});
