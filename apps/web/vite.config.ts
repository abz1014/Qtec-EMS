/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** The SIL Open Font License asks that its text goes with the fonts, so the build writes it beside them. */
function fontLicences(): Plugin {
  const licences = {
    'OFL-Saira.txt': './src/design/faceplate/OFL.txt',
    'OFL-Inter.txt': './node_modules/@fontsource-variable/inter/LICENSE',
  };
  return {
    name: 'font-licences',
    apply: 'build',
    generateBundle() {
      for (const [name, from] of Object.entries(licences)) {
        const source = readFileSync(new URL(from, import.meta.url));
        this.emitFile({ type: 'asset', fileName: `assets/${name}`, source });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), fontLicences()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@qtech-ems/contracts': fileURLToPath(
        new URL('../../packages/contracts/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET ?? 'http://127.0.0.1:3118',
        changeOrigin: false,
      },
    },
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        // echarts + zrender only (not echarts-for-react/react), so the chunk stays lazy.
        manualChunks: (id) =>
          /\/node_modules\/(echarts|zrender)\//.test(id) ? 'echarts' : undefined,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts', './src/test-clock.ts'],
    // Tests are deterministic; the limit only has to survive a machine running several jsdom workers at once.
    testTimeout: 20_000,
    css: false,
    // Playwright specs live in e2e/ and are run by `pnpm e2e` / `pnpm qa`, not by Vitest.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/dist-mock/**',
      'e2e/**',
      // Timing benchmarks run alone via `pnpm bench` so parallel test workers cannot skew them.
      ...(process.env.QTECH_BENCH ? [] : ['**/*.perf.test.ts']),
    ],
  },
});
