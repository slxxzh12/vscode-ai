import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OFFICIAL_MARKER, BACKUP_KEEP, canMigrateFromVersion, markOfficialDir,
  backupWorkflowDir, listDirBackups, restoreNonOfficial, findOfficialDirs,
} from '../workflow-upgrade.js';
import { createWorkflowStore } from '../workflow-store.js';

function tmp(prefix = 'df-wfupg-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function write(p, content = 'x') { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content, 'utf8'); }
function wf(id, label) { return { id, label, stages: [{ id: 's', label: 'S', group: '', prompts: ['p'] }] }; }

test('canMigrateFromVersion：仅 2026-12-28 之后的旧版本才做数据迁移', () => {
  assert.equal(canMigrateFromVersion(''), false);
  assert.equal(canMigrateFromVersion('v20261227_235959'), false);
  assert.equal(canMigrateFromVersion('v20261228_000001'), false);
  assert.equal(canMigrateFromVersion('v20261229_000001'), true);
  assert.equal(canMigrateFromVersion('20261230'), true);
});

test('backupWorkflowDir：按升级时间精确到秒备份，并只保留最近 5 个版本', () => {
  const root = tmp();
  const dir = path.join(root, 'workflows');
  write(path.join(dir, 'a.md'), 'a');
  const b1 = backupWorkflowDir(dir, { now: new Date(2026, 11, 29, 15, 30, 45).getTime() });
  assert.equal(path.basename(b1), 'workflows.bak-20261229153045');
  assert.equal(fs.readFileSync(path.join(b1, 'a.md'), 'utf8'), 'a');
  for (let i = 1; i <= 6; i++) {
    backupWorkflowDir(dir, { now: new Date(2026, 11, 29, 15, 30, 45 + i).getTime() });
  }
  const backups = listDirBackups(root, 'workflows');
  assert.equal(backups.length, BACKUP_KEEP);
  assert.equal(backups[0].stamp, '20261229153047');
  assert.equal(backups.at(-1).stamp, '20261229153051');
});

test('restoreNonOfficial：只 copy 非官方（无 void.done）内容，官方目录不覆盖', () => {
  const root = tmp();
  const backup = path.join(root, 'workflows.bak-20261229153045');
  // 官方目录带 void.done；用户目录不带
  write(path.join(backup, 'zh-CN', '100_官方', OFFICIAL_MARKER), '');
  write(path.join(backup, 'zh-CN', '100_官方', '100_a.md'), 'old-official');
  write(path.join(backup, 'zh-CN', '300_用户', '100_u.md'), 'user');
  const target = path.join(root, 'workflows');
  write(path.join(target, 'zh-CN', '100_官方', OFFICIAL_MARKER), '');
  write(path.join(target, 'zh-CN', '100_官方', '100_a.md'), 'new-official');

  const r = restoreNonOfficial({ backupDir: backup, targetDir: target });
  assert.equal(r.skipped, false);
  assert.equal(r.official, 1);
  assert.equal(fs.readFileSync(path.join(target, 'zh-CN', '100_官方', '100_a.md'), 'utf8'), 'new-official');
  assert.equal(fs.readFileSync(path.join(target, 'zh-CN', '300_用户', '100_u.md'), 'utf8'), 'user');
});

test('restoreNonOfficial：备份中没有任何 void.done（首次升级）时不 copy 任何内容', () => {
  const root = tmp();
  const backup = path.join(root, 'workflows.bak-20261229153045');
  write(path.join(backup, 'zh-CN', '100_官方', '100_a.md'), 'old');
  write(path.join(backup, 'zh-CN', '300_用户', '100_u.md'), 'user');
  const target = path.join(root, 'workflows');
  const r = restoreNonOfficial({ backupDir: backup, targetDir: target });
  assert.equal(r.skipped, true);
  assert.equal(r.copied, 0);
  assert.equal(fs.existsSync(path.join(target, 'zh-CN', '300_用户')), false);
});

test('findOfficialDirs 递归识别含 void.done 的工作流目录', () => {
  const root = tmp();
  markOfficialDir(path.join(root, 'zh-CN', '100_A'));
  write(path.join(root, 'zh-CN', '200_B', '100_p.md'), 'p');
  const dirs = findOfficialDirs(root);
  assert.deepEqual([...dirs].map((d) => d.replace(/\\/g, '/')), ['zh-CN/100_A']);
});

test('seedDir：官方工作流启动时写入 void.done，用户自建工作流不打标记', () => {
  const seed = tmp();
  const seedDir = path.join(seed, '.opencode', 'workflows');
  const zhSeed = path.join(seedDir, 'zh-CN');
  write(path.join(zhSeed, '100_官方流', '200_a.md'), 'official');
  const dir = tmp();
  write(path.join(dir, 'zh-CN', '100_官方流', '200_a.md'), 'local');
  write(path.join(dir, 'zh-CN', '300_用户流', '100_u.md'), 'user');

  createWorkflowStore({ dir, seedDir });

  assert.ok(fs.existsSync(path.join(dir, 'zh-CN', '100_官方流', OFFICIAL_MARKER)));
  assert.equal(fs.existsSync(path.join(dir, 'zh-CN', '300_用户流', OFFICIAL_MARKER)), false);
});

test('seedDir：新补入的官方工作流也带 void.done 标记', () => {
  const seed = tmp();
  const seedDir = path.join(seed, '.opencode', 'workflows');
  write(path.join(seedDir, 'zh-CN', '100_新流', '200_a.md'), 'official');
  const dir = tmp();
  createWorkflowStore({ dir, seedDir });
  assert.ok(fs.existsSync(path.join(dir, 'zh-CN', '100_新流', OFFICIAL_MARKER)));
});
