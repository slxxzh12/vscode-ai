import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { esbuildMinifyPlugin } from '../scripts/esbuild-minify-plugin.mjs';

export default defineConfig({
  plugins: [vue(), esbuildMinifyPlugin()],
  base: './',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    lib: { entry: 'src/standalone.ts', formats: ['es'], fileName: 'index', cssFileName: 'style' },
    outDir: 'dist/standalone',
    emptyOutDir: true,
    // 压缩由 esbuildMinifyPlugin 完成（跳过内置 vite:esbuild-transpile 的大 chunk 临时文件路径）。
    target: 'esnext',
    minify: false,
    cssMinify: 'esbuild',
    rollupOptions: { output: { chunkFileNames: 'chunks/[name]-[hash].js' } },
    cssCodeSplit: false,
  },
});
