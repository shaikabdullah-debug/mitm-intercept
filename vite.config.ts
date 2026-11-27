import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const src = (p: string): string => fileURLToPath(new URL(`./src/${p}`, import.meta.url));

// Plain multi-entry build rooted at src/. HTML pages land at the root of dist/
// (dist/panel.html, dist/sidepanel.html, dist/devtools.html) with ./assets/ links.
// The service worker is emitted at a fixed name because manifest.json references it.
export default defineConfig(({ mode }) => ({
  root: 'src',
  base: './',
  publicDir: '../public',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'chrome120',
    minify: mode !== 'development',
    sourcemap: mode === 'development' ? 'inline' : false,
    modulePreload: false,
    rollupOptions: {
      input: {
        background: src('background/index.ts'),
        devtools: src('devtools.html'),
        panel: src('panel.html'),
        sidepanel: src('sidepanel.html'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
}));
