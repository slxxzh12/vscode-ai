import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildZip } from '../collaboration/zip.js';
import { normalizeUsDirName, putPlanZip, putPlanFiles } from '../pipeline/plan-upload.js';
import { parseMergeUrl, fetchMrDocs } from '../pipeline/mr-docs.js';

const US = 'US000123-20261230-演示方案';

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function zipOf(entries) {
  return buildZip(entries.map(([name, text]) => ({ name, data: Buffer.from(text) })));
}

test('normalizeUsDirName：支持单层 US 与 特性目录/US 两级方案目录', () => {
  assert.equal(normalizeUsDirName(US), US);
  assert.equal(normalizeUsDirName('F0001-a/US000123-20261230-x'), 'F0001-a/US000123-20261230-x');
  assert.throws(() => normalizeUsDirName('US000123'), (e) => e.code === 'bad-us');
  assert.throws(() => normalizeUsDirName('../US000123-20261230-x'), (e) => e.code === 'bad-us');
  assert.throws(() => normalizeUsDirName('F0001-a/US123-b'), (e) => e.code === 'bad-us');
  assert.throws(() => normalizeUsDirName('X0001-a/US000123-20261230-x'), (e) => e.code === 'bad-us');
});

test('putPlanZip：解压到 solutionDir/<us>，zip 自带同名 US 顶层目录时自动去重一层', async () => {
  const solutionDir = tmp('df-plan-sol-');
  const z1 = zipOf([
    [`${US}/方案设计.md`, '# 方案'],
    [`${US}/验收清单.md`, '- [ ] A'],
  ]);
  const r1 = await putPlanZip({ solutionDir, us: US, zipBuffer: z1 });
  assert.equal(r1.us, US);
  assert.equal(fs.readFileSync(path.join(solutionDir, US, '方案设计.md'), 'utf8'), '# 方案');
  assert.ok(!fs.existsSync(path.join(solutionDir, US, US)));

  const z2 = zipOf([['方案设计.md', '# 直接内容']]);
  await putPlanZip({ solutionDir, us: 'US000124-20261230-直接', zipBuffer: z2 });
  assert.equal(fs.readFileSync(path.join(solutionDir, 'US000124-20261230-直接', '方案设计.md'), 'utf8'), '# 直接内容');
  await assert.rejects(() => putPlanZip({ solutionDir, us: 'bad', zipBuffer: z2 }), (e) => e.code === 'bad-us');
});

test('putPlanZip：solutionDir 不存在时自动创建目录再解压', async () => {
  const base = tmp('df-plan-newdir-');
  const solutionDir = path.join(base, 'docs', 'version');
  assert.ok(!fs.existsSync(solutionDir));
  const z = zipOf([[`${US}/方案设计.md`, '# 方案']]);
  const r = await putPlanZip({ solutionDir, us: US, zipBuffer: z });
  assert.equal(r.dir, path.join(solutionDir, US));
  assert.equal(fs.readFileSync(path.join(solutionDir, US, '方案设计.md'), 'utf8'), '# 方案');
});

test('putPlanZip：zip 无 US 目录时按文件名生成 US 目录并写入', async () => {
  const base = tmp('df-plan-usgen-');
  const solutionDir = path.join(base, 'docs', 'version');
  const z = zipOf([['2027-01-01-8y-history-window-design.md', '# 方案']]);
  const r = await putPlanZip({ solutionDir, zipBuffer: z, filename: '2027-01-01-8y-history-window-design.zip' });
  assert.equal(r.us, 'US000001-20270101-8y-history-window-design');
  assert.equal(fs.readFileSync(path.join(solutionDir, r.us, '2027-01-01-8y-history-window-design.md'), 'utf8'), '# 方案');
  const r2 = await putPlanZip({ solutionDir, zipBuffer: z, filename: '2027-01-02-another.zip' });
  assert.equal(r2.us, 'US000002-20270102-another');
});

test('putPlanZip：zip 带特性目录时保留特性目录并支持自动识别 US 目录', async () => {
  const solutionDir = tmp('df-plan-feat-');
  const us2 = 'US000002-20261230-通讯录数据扩展至8年';
  const feat = 'F0002-通讯录8年数据';
  const z = zipOf([
    `${feat}/${us2}/方案设计.md`,
    `${feat}/${us2}/验收清单.md`,
  ].map((n, i) => [n, i ? '- [ ] A' : '# 方案']));
  const r = await putPlanZip({ solutionDir, zipBuffer: z });
  assert.equal(r.us, `${feat}/${us2}`);
  assert.equal(fs.readFileSync(path.join(solutionDir, feat, us2, '方案设计.md'), 'utf8'), '# 方案');
  assert.ok(!fs.existsSync(path.join(solutionDir, feat, us2, feat)));
  assert.ok(!fs.existsSync(path.join(solutionDir, us2)));
});

test('putPlanFiles：写入文件并拒绝越界路径', () => {
  const solutionDir = tmp('df-plan-files-');
  const r = putPlanFiles({ solutionDir, us: US, files: [{ rel: '方案设计.md', data: Buffer.from('# x') }] });
  assert.equal(r.files, 1);
  assert.equal(fs.readFileSync(path.join(solutionDir, US, '方案设计.md'), 'utf8'), '# x');
  assert.throws(() => putPlanFiles({ solutionDir, us: US, files: [{ rel: '../evil.md', data: Buffer.from('x') }] }), (e) => e.code === 'bad-path');
});

test('parseMergeUrl：识别 GitHub / Gitee / GitLab 的 MR/PR 链接', () => {
  assert.deepEqual(parseMergeUrl('https://github.com/o/r/pull/12'), { provider: 'github', host: 'github.com', protocol: 'https:', owner: 'o', repo: 'r', repoPath: 'o/r', number: '12' });
  assert.equal(parseMergeUrl('https://gitee.com/o/r/pulls/7').provider, 'gitee');
  assert.equal(parseMergeUrl('https://gitee.com/o/r/pulls/7').number, '7');
  const gl = parseMergeUrl('https://gitlab.com/g/sub/r/-/merge_requests/9');
  assert.equal(gl.provider, 'gitlab');
  assert.equal(gl.repoPath, 'g/sub/r');
  assert.equal(gl.number, '9');
  assert.throws(() => parseMergeUrl('not-a-url'), (e) => e.code === 'bad-merge-url');
});

test('fetchMrDocs：按 US 过滤 MR 变更文件并取回内容（mock fetch）', async () => {
  const seen = [];
  const fetchFn = async (url) => {
    seen.push(url);
    if (url.includes('/pulls/7?')) return { ok: true, status: 200, json: async () => ({ head: { sha: 'sha1' } }) };
    if (url.includes('/pulls/7/files')) {
      return {
        ok: true, status: 200,
        json: async () => ([
          { filename: `docs/version/${US}/方案设计.md`, status: 'modified', raw_url: 'https://gitee.com/raw/plan' },
          { filename: 'docs/version/other/README.md', status: 'modified', raw_url: 'https://gitee.com/raw/other' },
          { filename: `docs/version/${US}/deleted.md`, status: 'removed', raw_url: 'https://gitee.com/raw/deleted' },
        ]),
      };
    }
    if (url === 'https://gitee.com/raw/plan') return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('# 方案') };
    if (url.startsWith('https://api.github.com/repos/o/r/pulls/12')) {
      if (url.endsWith('/pulls/12')) return { ok: true, status: 200, json: async () => ({ head: { sha: 'gh1' } }) };
      if (url.includes('/files')) return { ok: true, status: 200, json: async () => ([{ filename: `${US}/方案设计.md`, status: 'added' }]) };
    }
    if (url.startsWith('https://raw.githubusercontent.com/o/r/gh1/')) return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('# gh') };
    return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' };
  };
  const r = await fetchMrDocs({ url: 'https://gitee.com/o/r/pulls/7', us: US, fetchFn });
  assert.equal(r.provider, 'gitee');
  assert.deepEqual(r.files.map((f) => f.rel), ['方案设计.md']);
  assert.equal(r.files[0].data.toString('utf8'), '# 方案');
  const g = await fetchMrDocs({ url: 'https://github.com/o/r/pull/12', us: US, fetchFn });
  assert.equal(g.files[0].rel, '方案设计.md');
  assert.equal(g.files[0].data.toString('utf8'), '# gh');
  assert.ok(seen.some((u) => u.includes('/pulls/7/files')));
});
