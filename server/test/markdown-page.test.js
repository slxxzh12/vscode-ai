import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdownDocument } from '../markdown-page.js';

function readConfig(html) {
  const m = /<script type="application\/json" id="mdv-config">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'mdv-config should exist');
  return JSON.parse(m[1]);
}

test('页面壳只注入配置原文与 markdown-viewer 资源', () => {
  const md = '```mermaid-data\nreturn "pie title X\\n  \\"a\\" : 1"\n```';
  const html = renderMarkdownDocument(md, 't');
  const config = readConfig(html);
  assert.equal(config.content, md);
  assert.equal(config.filename, 't');
  assert.equal(config.theme, 'auto');
  assert.ok(config.locale === 'zh-CN' || config.locale === 'en');
  assert.match(html, /class="md-body md-page" data-mdv/);
  assert.match(html, /href="\/_mdv\/style\.css"/);
  assert.match(html, /id="mdv-config"/);
  assert.match(html, /src="\/_mdv\/index\.js"/);
  assert.match(html, /<noscript>/);
  assert.doesNotMatch(html, /class="mermaid-data"/);
});

test('样式块不再由服务端渲染，原文完整进入配置', () => {
  const md = [
    '# 标题',
    '<style>.a { animation: fade 1s; }</style>',
    '<style data-scope="page">body { background: #000; }</style>',
    '<div class="a">x</div>',
  ].join('\n');
  const html = renderMarkdownDocument(md, 't');
  const config = readConfig(html);
  assert.equal(config.content, md);
  assert.doesNotMatch(html, /@scope/);
  assert.doesNotMatch(html, /<h1>标题<\/h1>/);
});

test('普通文档不再包含服务端渲染正文', () => {
  const html = renderMarkdownDocument('# 标题\n\n正文', 't');
  const config = readConfig(html);
  assert.equal(config.content, '# 标题\n\n正文');
  assert.doesNotMatch(html, /<h1>/);
  assert.doesNotMatch(html, /<p>/);
});

test('配置内容里的 < 被转义，避免提前闭合 script 与 XSS', () => {
  const md = '<script>alert(1)</script><img src=x onerror=alert(1)>';
  const html = renderMarkdownDocument(md, 't');
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /\\u003cscript>/);
  const config = readConfig(html);
  assert.equal(config.content, md);
  assert.doesNotMatch(html, /<img src=x/);
});

test('标题被 HTML 转义', () => {
  const html = renderMarkdownDocument('x', '<t&t>');
  assert.match(html, /<title>&lt;t&amp;t&gt;<\/title>/);
});

test('空文档与 CRLF 原文仍输出可挂载页面壳', () => {
  const empty = renderMarkdownDocument('', 'empty.md');
  assert.equal(readConfig(empty).content, '');
  assert.match(empty, /data-mdv/);
  assert.match(empty, /<noscript>/);
  const crlf = '# A\r\n\r\nB';
  assert.equal(readConfig(renderMarkdownDocument(crlf, 'crlf.md')).content, crlf);
});

test('内联主题脚本识别旧版 Edge，并默认浅色避免黑色背景', () => {
  const html = renderMarkdownDocument('x', 't');
  assert.match(html, /legacy-edge/);
  assert.match(html, /Edg\\\/\(\\d\+\)/);
  assert.match(html, /d\.dataset\.theme='light'/);
});
