import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const root = dirname(fileURLToPath(import.meta.url));

// The main process owns every secret and network call. The renderer is UI only.
export default defineConfig({
  main: {
    // electron-store is ESM-only, so it is bundled rather than required at runtime.
    plugins: [externalizeDepsPlugin({ exclude: ['electron-store', 'conf'] })],
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: { main: resolve(root, 'ipc/main.ts') },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: { preload: resolve(root, 'ipc/preload.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(root, 'ui'),
    plugins: [react(), tailwindcss()],
    build: {
      outDir: resolve(root, 'out/renderer'),
      rollupOptions: { input: { index: resolve(root, 'ui/index.html') } },
    },
  },
});
