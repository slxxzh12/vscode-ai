import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeSelfVerifyConfig, readSelfVerifyConfig, applySelfVerifySetup, listVerifyDocs, buildSelfVerifyPrompt,
  resolveVerifyDir, buildVerifyDocsHint, verifyShotsDir, listVerifyImages,
} from '../pipeline/self-verify.js';

function tmpDir(prefix = 'df-self-verify-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('normalizeSelfVerifyConfig：提取 files/commands 并限制 timeout，支持顶层简写', () => {
  const c = normalizeSelfVerifyConfig({
    files: [{ to: 'a.txt', content: 'x' }, { to: 'b.txt', from: 'tpl/b.txt' }, { to: '' }],
    commands: ['echo 1', '', 2],
    timeoutMs: 999999999,
  });
  assert.equal(c.files.length, 2);
  assert.deepEqual(c.files[0], { to: 'a.txt', from: '', content: 'x' });
  assert.deepEqual(c.commands, ['echo 1']);
  assert.equal(c.timeoutMs, 30 * 60 * 1000);
});

test('readSelfVerifyConfig：无配置返回空、坏 JSON 返回 bad-config、目录不存在 bad-verify-dir', () => {
  const dir = tmpDir();
  const empty = readSelfVerifyConfig(dir);
  assert.equal(empty.error, undefined);
  assert.equal(empty.config.files.length, 0);
  fs.writeFileSync(path.join(dir, 'verify.config.json'), '{bad', 'utf8');
  assert.equal(readSelfVerifyConfig(dir).error, 'bad-config');
  assert.equal(readSelfVerifyConfig(path.join(dir, 'missing')).error, 'bad-verify-dir');
});

test('applySelfVerifySetup：写入内容文件、复制模板文件、按顺序执行命令', async () => {
  const verifyDir = tmpDir('df-sv-verify-');
  const codeDir = tmpDir('df-sv-code-');
  fs.mkdirSync(path.join(verifyDir, 'tpl'), { recursive: true });
  fs.writeFileSync(path.join(verifyDir, 'tpl', 'app.conf'), 'mode=test\n', 'utf8');
  fs.writeFileSync(path.join(verifyDir, 'verify.config.json'), JSON.stringify({
    setup: {
      files: [
        { to: 'conf/app.conf', from: 'tpl/app.conf' },
        { to: 'local.json', content: '{"ok":true}' },
      ],
      commands: ['npm.cmd install', 'echo done'],
    },
  }), 'utf8');
  const ran = [];
  const runCommand = async (cmd, opts) => {
    ran.push({ cmd, cwd: opts.cwd });
    return { exitCode: 0, timedOut: false, ok: true, stdout: 'ok', stderr: '' };
  };
  const r = await applySelfVerifySetup({ verifyDir, codeDir }, { runCommand });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(codeDir, 'conf', 'app.conf'), 'utf8'), 'mode=test\n');
  assert.equal(fs.readFileSync(path.join(codeDir, 'local.json'), 'utf8'), '{"ok":true}');
  assert.deepEqual(ran.map((x) => x.cmd), ['npm.cmd install', 'echo done']);
  assert.equal(ran[0].cwd, path.resolve(codeDir));
  assert.equal(r.files.length, 2);
  assert.equal(r.commands.length, 2);
});

test('applySelfVerifySetup：越界目标拒绝、命令失败/超时返回错误；非法目录返回 bad-*', async () => {
  const verifyDir = tmpDir('df-sv-verify2-');
  const codeDir = tmpDir('df-sv-code2-');
  fs.writeFileSync(path.join(verifyDir, 'verify.config.json'), JSON.stringify({
    setup: { files: [{ to: '../evil.txt', content: 'x' }] },
  }), 'utf8');
  const badTarget = await applySelfVerifySetup({ verifyDir, codeDir }, { runCommand: async () => ({ ok: true }) });
  assert.equal(badTarget.ok, false);
  assert.equal(badTarget.error, 'setup-files-failed');
  assert.equal(fs.existsSync(path.join(path.dirname(codeDir), 'evil.txt')), false);

  fs.writeFileSync(path.join(verifyDir, 'verify.config.json'), JSON.stringify({
    setup: { commands: ['false'] },
  }), 'utf8');
  const cmdFail = await applySelfVerifySetup({ verifyDir, codeDir }, {
    runCommand: async () => ({ exitCode: 1, timedOut: false, ok: false, stdout: '', stderr: 'boom' }),
  });
  assert.equal(cmdFail.ok, false);
  assert.equal(cmdFail.error, 'setup-command-failed');
  assert.equal(cmdFail.commands[0].exitCode, 1);

  const timedOut = await applySelfVerifySetup({ verifyDir, codeDir }, {
    runCommand: async () => ({ exitCode: -1, timedOut: true, ok: false, stdout: '', stderr: '' }),
  });
  assert.equal(timedOut.error, 'setup-command-timeout');

  assert.equal((await applySelfVerifySetup({ verifyDir: '', codeDir })).error, 'bad-verify-dir');
  assert.equal((await applySelfVerifySetup({ verifyDir, codeDir: '' })).error, 'bad-code-dir');
});

test('listVerifyDocs：递归列出验证 Markdown 并排序，忽略其它文件', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'verify.config.json'), '{}', 'utf8');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, '02-登录.md'), '# 2', 'utf8');
  fs.writeFileSync(path.join(dir, '01-首页.md'), '# 1', 'utf8');
  fs.writeFileSync(path.join(dir, 'sub', '03-详情.md'), '# 3', 'utf8');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x', 'utf8');
  assert.deepEqual(listVerifyDocs(dir), ['01-首页.md', '02-登录.md', 'sub/03-详情.md']);
  assert.deepEqual(listVerifyDocs(path.join(dir, 'missing')), []);
});

test('buildSelfVerifyPrompt：包含代码仓/验证目录、验证 Markdown 列表与约束', () => {
  const p = buildSelfVerifyPrompt({
    verifyDir: 'V', codeDir: 'C', docs: ['01-a.md', 'sub/02-b.md'],
    setup: { ok: true, files: [{}], commands: [{}, {}] },
  });
  assert.ok(p.includes('开发自验证'));
  assert.ok(p.includes('C'));
  assert.ok(p.includes('V/01-a.md'));
  assert.ok(p.includes('V/sub/02-b.md'));
  assert.ok(p.includes('写入/复制文件 1 个'));
  assert.ok(p.includes('执行 setup 命令 2 条'));
  assert.ok(/不要编造验证通过/.test(p));
  assert.ok(/不要执行 git commit/.test(p));
  assert.ok(p.includes('退出条件'));
  assert.ok(p.includes('自验证退出条件'));
});

test('resolveVerifyDir：从方案目录同级 verify 或配置路径找到开发自验证目录', () => {
  const root = tmpDir('df-rv-');
  const sol = path.join(root, 'docs', 'version');
  fs.mkdirSync(sol, { recursive: true });
  assert.equal(resolveVerifyDir({ solutionDir: sol }), '');
  const sibling = path.join(root, 'docs', 'verify');
  fs.mkdirSync(sibling, { recursive: true });
  assert.equal(resolveVerifyDir({ solutionDir: sol }), sibling);
  assert.equal(resolveVerifyDir({ solutionDir: path.join(root, 'nope'), verifyPath: sibling }), sibling);
  const explicit = path.join(root, 'explicit-verify');
  fs.mkdirSync(explicit, { recursive: true });
  assert.equal(resolveVerifyDir({ solutionDir: sol, verifyPath: explicit }), explicit);
});

test('buildVerifyDocsHint / verifyShotsDir / listVerifyImages：列出验证文档、退出条件与截图', () => {
  const root = tmpDir('df-hint-');
  const code = path.join(root, 'code');
  const shots = verifyShotsDir(code, 'US000001-demo');
  fs.mkdirSync(path.join(shots, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(shots, '01-home.png'), 'x');
  fs.writeFileSync(path.join(shots, 'sub', '02-detail.jpg'), 'x');
  fs.writeFileSync(path.join(shots, 'notes.txt'), 'x');
  assert.deepEqual(listVerifyImages(shots), ['01-home.png', 'sub/02-detail.jpg']);
  const hint = buildVerifyDocsHint({
    verifyDir: 'V', docs: ['01-验证.md'], shotsDir: shots,
    setup: { ok: true, files: [{}], commands: [] },
  });
  assert.ok(hint.includes('开发自验证目录：V'));
  assert.ok(hint.includes('V/01-验证.md'));
  assert.ok(hint.includes('退出条件'));
  assert.ok(hint.includes(shots.replace(/\\/g, '/')));
  assert.ok(hint.includes('验证截图'));
});
