import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  DEFAULT_REQUIRED_SKILLS, hashDir, validatePregate, validateUsStructure, writeMarker,
} from '../pipeline/doc-gate.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'doc-gate-hash.js');

function tmpUs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-doc-gate-'));
  fs.writeFileSync(path.join(dir, '方案设计.md'), '# 方案\n');
  fs.writeFileSync(path.join(dir, '验收清单.md'), '| A1 | x |\n');
  return dir;
}

function allPass(override = {}) {
  return DEFAULT_REQUIRED_SKILLS.map((s) => ({ skill: s, status: 'pass', at: '2026-12-08T10:00:00', evidence: 'e', ...override }));
}

function readMarker(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'pregate.json'), 'utf8'));
}

test('doc-gate：hashDir 稳定且随正文变化', () => {
  const dir = tmpUs();
  const h1 = hashDir(dir);
  assert.equal(hashDir(dir), h1);
  fs.writeFileSync(path.join(dir, '方案设计.md'), '# 方案改\n');
  assert.notEqual(hashDir(dir), h1);
});

test('doc-gate：必需 skill 全部应用时 write pass 且校验通过', () => {
  const dir = tmpUs();
  const marker = writeMarker(dir, { appliedSkills: allPass() });
  assert.equal(marker.status, 'pass');
  assert.deepEqual(marker.requiredSkills, DEFAULT_REQUIRED_SKILLS);
  assert.equal(validatePregate(dir).ok, true);
});

test('validateUsStructure：要求方案设计/验收清单，涉及数据库时要求 db.sql', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-struct-'));
  assert.equal(validateUsStructure(base).reason, 'plan_doc_missing');
  fs.writeFileSync(path.join(base, '方案设计.md'), '# 方案设计\n', 'utf8');
  assert.equal(validateUsStructure(base).reason, 'acceptance_missing');
  fs.writeFileSync(path.join(base, '验收清单.md'), '# 验收清单\n\n- 无条目\n', 'utf8');
  assert.equal(validateUsStructure(base).reason, 'acceptance_empty');
  fs.writeFileSync(path.join(base, '验收清单.md'), '# 验收清单\n\n- [ ] A1 功能可用\n', 'utf8');
  assert.equal(validateUsStructure(base).ok, true);

  fs.writeFileSync(path.join(base, '方案设计.md'), '# 方案设计\n\n新增数据库表与 SQL 迁移。\n', 'utf8');
  assert.equal(validateUsStructure(base).reason, 'db_sql_missing');
  fs.writeFileSync(path.join(base, 'db.sql'), '', 'utf8');
  assert.equal(validateUsStructure(base).reason, 'db_sql_empty');
  fs.writeFileSync(path.join(base, 'db.sql'), 'CREATE TABLE t (id INT PRIMARY KEY);\n', 'utf8');
  assert.equal(validateUsStructure(base).ok, true);

  fs.writeFileSync(path.join(base, '方案设计.md'), '# 方案设计\n\n新增 HTTP API 接口。\n', 'utf8');
  assert.equal(validateUsStructure(base).reason, 'api_yaml_missing');
  fs.writeFileSync(path.join(base, 'api.yaml'), '', 'utf8');
  assert.equal(validateUsStructure(base).reason, 'api_yaml_empty');
  fs.writeFileSync(path.join(base, 'api.yaml'), 'openapi: 3.0.0\npaths: {}\n', 'utf8');
  assert.equal(validateUsStructure(base).ok, true);
});

test('doc-gate：缺标记 / 坏 JSON', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'df-gate-'));
  assert.equal(validatePregate(empty).reason, 'gate_missing');

  const bad = tmpUs();
  fs.writeFileSync(path.join(bad, 'pregate.json'), '{oops');
  assert.equal(validatePregate(bad).reason, 'gate_unparsable');
});

test('doc-gate：缺必需 skill → incomplete 且 gate_skills_missing', () => {
  const dir = tmpUs();
  const marker = writeMarker(dir, { appliedSkills: [{ skill: 'brainstorming', status: 'pass' }] });
  assert.equal(marker.status, 'incomplete');
  const r = validatePregate(dir);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^gate_skills_missing:/);
  assert.match(r.reason, /plan-eng-review/);
});

test('doc-gate：skill 未通过 → gate_skill_not_passed', () => {
  const dir = tmpUs();
  writeMarker(dir, {
    appliedSkills: DEFAULT_REQUIRED_SKILLS.map((s) => (s === 'plan-eng-review' ? { skill: s, status: 'fail' } : { skill: s, status: 'pass' })),
  });
  assert.equal(validatePregate(dir).reason, 'gate_skill_not_passed:plan-eng-review');
});

test('doc-gate：N/A 需带理由，带理由可通过', () => {
  const dir = tmpUs();
  writeMarker(dir, {
    appliedSkills: DEFAULT_REQUIRED_SKILLS.map((s) => (s === 'plan-eng-review' ? { skill: s, status: 'N/A' } : { skill: s, status: 'pass' })),
  });
  assert.equal(validatePregate(dir).reason, 'gate_skill_not_passed:plan-eng-review');

  writeMarker(dir, {
    appliedSkills: DEFAULT_REQUIRED_SKILLS.map((s) => (s === 'plan-eng-review' ? { skill: s, status: 'N/A', reason: '无后端改动' } : { skill: s, status: 'pass' })),
  });
  assert.equal(validatePregate(dir).ok, true);
});

test('doc-gate：openIssues 非 0 → gate_open_issues', () => {
  const dir = tmpUs();
  writeMarker(dir, { appliedSkills: allPass() });
  const m = readMarker(dir);
  m.openIssues = 2;
  m.planHash = hashDir(dir);
  fs.writeFileSync(path.join(dir, 'pregate.json'), JSON.stringify(m));
  assert.equal(validatePregate(dir).reason, 'gate_open_issues');
});

test('doc-gate：status 非 pass → gate_status', () => {
  const dir = tmpUs();
  writeMarker(dir, { appliedSkills: allPass() });
  const m = readMarker(dir);
  m.status = 'fail';
  m.planHash = hashDir(dir);
  fs.writeFileSync(path.join(dir, 'pregate.json'), JSON.stringify(m));
  assert.equal(validatePregate(dir).reason, 'gate_status');
});

test('doc-gate：正文改动 → gate_hash_mismatch', () => {
  const dir = tmpUs();
  writeMarker(dir, { appliedSkills: allPass() });
  fs.writeFileSync(path.join(dir, '验收清单.md'), '| A1 | changed |\n');
  assert.equal(validatePregate(dir).reason, 'gate_hash_mismatch');
});

test('doc-gate CLI：--check 通过 exit 0、缺失 exit 非 0', () => {
  const okDir = tmpUs();
  writeMarker(okDir, { appliedSkills: allPass() });
  assert.doesNotThrow(() => execFileSync(process.execPath, [SCRIPT, okDir, '--check'], { stdio: 'pipe' }));
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-gate-cli-'));
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, badDir, '--check'], { stdio: 'pipe' }));
});

test('doc-gate CLI：--write 缺必需 skill 时不写 pass（退出非 0）', () => {
  const dir = tmpUs();
  fs.writeFileSync(path.join(dir, 'pregate.input.json'), JSON.stringify({ appliedSkills: [{ skill: 'brainstorming', status: 'pass' }] }));
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, dir, '--write'], { stdio: 'pipe' }));
  assert.equal(readMarker(dir).status, 'incomplete');
});
