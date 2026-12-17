import { build } from 'esbuild';

const DEFAULT_TARGET = ['chrome107', 'edge107', 'firefox104', 'safari16'];

// 用 esbuild.build(stdin) 完成 chunk 级压缩/语法降级，避免大 chunk 走 transform 的临时文件路径（Windows 下偶发 Access is denied）。
export function esbuildMinifyPlugin(options = {}) {
  const target = options.target || DEFAULT_TARGET;
  return {
    name: 'df-esbuild-minify',
    apply: 'build',
    enforce: 'post',
    async renderChunk(code, chunk) {
      if (!code) return null;
      const result = await build({
        stdin: {
          contents: code,
          loader: 'js',
          sourcefile: chunk.fileName,
          resolveDir: process.cwd(),
        },
        write: false,
        bundle: false,
        minify: true,
        charset: 'utf8',
        target,
        logLevel: 'silent',
      });
      const out = result.outputFiles && result.outputFiles[0];
      if (!out) return null;
      return { code: out.text };
    },
  };
}
