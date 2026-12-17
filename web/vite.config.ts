import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { esbuildMinifyPlugin } from '../scripts/esbuild-minify-plugin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function configPort(): number {
  try {
    const xml = fs.readFileSync(path.join(__dirname, '..', 'config', 'devflow.xml'), 'utf8');
    const m = xml.match(/<server\b[^>]*\bport\s*=\s*"(\d+)"/i);
    if (m) return Number(m[1]);
  } catch { /* ignore */ }
  return 22222;
}
const PORT = Number(process.env.DEVFLOW_PORT || configPort());

export default defineConfig({
  plugins: [vue(), esbuildMinifyPlugin()],
  server: {
    watch: { ignored: ['**/*.tmp', '**/node_modules/**'] },
    proxy: {
      '/api': { target: `http://127.0.0.1:${PORT}`, changeOrigin: true },
      '/ws': { target: `ws://127.0.0.1:${PORT}`, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    // 压缩由 esbuildMinifyPlugin 完成（跳过内置 vite:esbuild-transpile 的大 chunk 临时文件路径）。
    target: 'esnext',
    minify: false,
    cssMinify: 'esbuild',
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        'ai-run': path.resolve(__dirname, 'ai-run.html'),
      },
    },
  },
});
