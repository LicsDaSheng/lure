import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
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
