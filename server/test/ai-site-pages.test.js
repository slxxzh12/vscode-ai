import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n.js';
import { loginPage, listPage, formPage, runPage } from '../ai-site/pages.js';

const PLUGIN = {
  name: 'translate', title: '翻译助手', description: '翻译文本', logo: 'logo.png', hasLogo: true,
  fields: [
    { key: 'text', label: '文本', type: 'textarea', required: true },
    { key: 'lang', label: '语言', type: 'select', options: ['中文', '英文'] },
    { key: 'n', label: '数量', type: 'number', min: 1, max: 9 },
  ],
};

test('pages：登录页只需 JWT token 字段', () => {
  setLocale('zh-CN');
  const html = loginPage({ base: '/ai' });
  assert.match(html, /<form[^>]+action="\/ai\/__login"/);
  assert.match(html, /name="token"/);
  assert.doesNotMatch(html, /name="username"/);
});

test('pages：列表页展示 logo/name/description 与链接', () => {
  const html = listPage({ base: '', plugins: [PLUGIN], authenticated: true });
  assert.match(html, /翻译助手/);
  assert.match(html, /翻译文本/);
  assert.match(html, /href="\/p\/translate"/);
  assert.match(html, /__assets\/logo\/translate/);
});

test('pages：流水线信息默认不展示，仅写代码工具表单页展示', () => {
  const pipeline = {
    id: 'default', name: '演示流水线', docsDir: 'D:/repo%docs', solutionDir: 'D:/repo%docs/version',
    codeDir: 'D:/repo%code', verifyDir: 'D:/repo%docs/verify',
  };
  const listHtml = listPage({ base: '/ai', plugins: [PLUGIN], pipeline });
  assert.doesNotMatch(listHtml, /<main>[\s\S]*<section class="pipebar">[\s\S]*<\/main>/);
  assert.doesNotMatch(listHtml, /D:\/repo%docs\/version/);
  const formHtml = formPage({ base: '/ai', plugin: PLUGIN, pipeline });
  assert.doesNotMatch(formHtml, /<section class="pipebar">/);
  assert.doesNotMatch(formHtml, /D:\/repo%docs/);
  const codeWriterHtml = formPage({ base: '/ai', plugin: { ...PLUGIN, name: 'code-writer' }, pipeline });
  assert.match(codeWriterHtml, /<section class="pipebar">/);
  assert.match(codeWriterHtml, /文档目录/);
  assert.match(codeWriterHtml, /方案目录/);
  assert.match(codeWriterHtml, /D:\/repo%docs\/version/);
});

test('pages：表单页按字段类型渲染', () => {
  const html = formPage({ base: '/ai', plugin: PLUGIN });
  assert.match(html, /<textarea[^>]+name="text"[^>]*required/);
  assert.match(html, /<select[^>]+name="lang"/);
  assert.match(html, /<option value="中文"/);
  assert.match(html, /<input[^>]+type="number"[^>]+name="n"/);
  assert.match(html, /\/__api\/run/);
  assert.match(html, /\/__run\//);
});

test('pages：执行终端页轮询运行状态并渲染输出', () => {
  const html = runPage({ base: '/ai', runId: 'r1' });
  assert.match(html, /\/__api\/runs\//);
  assert.match(html, /id="term"/);
  assert.match(html, /rundot/);
});
