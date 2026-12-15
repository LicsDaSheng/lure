import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const nonce = crypto.randomUUID();
export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: { index: 'src/main/index.ts', agent: 'src/agent/index.ts' },
        output: { format: 'es', entryFileNames: '[name].js' },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: 'src/preload/index.ts',
        output: {
          format: 'cjs',
          entryFileNames: 'index.cjs',
          inlineDynamicImports: true,
        },
      },
    },
  },
  renderer: {
    plugins: [
      react(),
      tailwind(),
      {
        name: 'dev-csp',
        apply: 'serve',
        config: () => ({ html: { cspNonce: nonce } }),
        transformIndexHtml(html) {
          return html
            .replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`)
            .replace(
              "connect-src 'self'",
              "connect-src 'self' ws://localhost:* ws://127.0.0.1:*",
            );
        },
      },
    ],
  },
});
