import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listSkills, detectSkillTargets, skillsStatus, installSkills, skillTargets, defaultSkillTarget, autoInstallMissingSkills, readVoidSkills, readSkillsChecked, markSkillsChecked, skillsStateFile, isFirstRunForVersion } from '../skills-install.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'df-skills-')); }

function writeSkill(root, id, body = '# skill') {
  const dir = path.join(root, ...id.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `${body} ${id}\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'extra.txt'), `${id}-extra\n`, 'utf8');
  return dir;
}

function fakeTargets() {
  const oc = tmp();
  const cc = tmp();
  return {
    ocTool: oc,
    ccTool: cc,
    targets: [
      { id: 'opencode', label: 'opencode', toolDir: oc, dir: path.join(oc, 'skills') },
      { id: 'claudecode', label: 'Claude Code', toolDir: cc, dir: path.join(cc, 'skills') },
    ],
  };
}

test('listSkills 递归识别 <group>/<skill>/SKILL.md 并忽略非技能目录', () => {
  const root = tmp();
  writeSkill(root, 'ecc/coding-standards');
  writeSkill(root, 'superpowers/brainstorming');
  fs.mkdirSync(path.join(root, 'not-a-skill'), { recursive: true });
  const out = listSkills(root);
  assert.deepEqual(out.map((s) => s.id), ['ecc/coding-standards', 'superpowers/brainstorming']);
  assert.equal(out[0].group, 'ecc');
  assert.equal(out[1].name, 'brainstorming');
});

test('detectSkillTargets 只返回检测到的工具（toolDir 或 skills 目录存在）', () => {
  const { targets, ocTool, ccTool } = fakeTargets();
  const got = detectSkillTargets(targets);
  assert.deepEqual(got.map((t) => t.id), ['opencode', 'claudecode']);
  assert.equal(got[0].exists, false, 'skills 目录还没建');
  const missing = detectSkillTargets([
    { id: 'ghost', label: 'Ghost', toolDir: path.join(tmp(), 'nope'), dir: path.join(tmp(), 'nope', 'skills') },
  ]);
  assert.equal(missing.length, 0);
  assert.ok(fs.existsSync(ocTool) && fs.existsSync(ccTool));
});

test('skillsStatus 统计每个目标的缺失技能，未检测到的工具不出现', () => {
  const { targets, ccTool } = fakeTargets();
  const src = tmp();
  writeSkill(src, 'ecc/a');
  writeSkill(src, 'gstack/b');
  writeSkill(path.join(ccTool, 'skills'), 'ecc/a');
  const st = skillsStatus({ sourceDirs: [src], targets });
  assert.deepEqual(st.skills, ['ecc/a', 'gstack/b']);
  assert.equal(st.targets.length, 2);
  assert.deepEqual(st.targets.find((t) => t.id === 'opencode').missing, ['ecc/a', 'gstack/b']);
  assert.deepEqual(st.targets.find((t) => t.id === 'claudecode').missing, ['gstack/b']);
  assert.equal(st.missing, 3);
});

test('installSkills 只补缺失、保留分组、不覆盖已有', () => {
  const { targets, ocTool, ccTool } = fakeTargets();
  const src = tmp();
  writeSkill(src, 'ecc/a', 'new');
  writeSkill(src, 'superpowers/b', 'new');
  const ocSkill = path.join(ocTool, 'skills', 'ecc', 'a');
  fs.mkdirSync(ocSkill, { recursive: true });
  fs.writeFileSync(path.join(ocSkill, 'SKILL.md'), 'old\n', 'utf8');

  const r = installSkills({ sourceDirs: [src], targets });
  assert.equal(r.skills, 2);
  assert.equal(r.installed, 3, 'opencode 装 1 个 + claudecode 装 2 个');
  const oc = r.targets.find((t) => t.id === 'opencode');
  assert.deepEqual(oc.installed, ['superpowers/b']);
  assert.equal(fs.readFileSync(path.join(ocSkill, 'SKILL.md'), 'utf8'), 'old\n', '已存在不覆盖');
  assert.ok(fs.existsSync(path.join(ocTool, 'skills', 'superpowers', 'b', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(ccTool, 'skills', 'ecc', 'a', 'extra.txt')), '整个技能目录一起拷');
});

test('installSkills 支持 targetIds 限定目标', () => {
  const { targets } = fakeTargets();
  const src = tmp();
  writeSkill(src, 'ecc/a');
  const r = installSkills({ sourceDirs: [src], targets, targetIds: ['claudecode'] });
  assert.deepEqual(r.targets.map((t) => t.id), ['claudecode']);
  assert.equal(r.installed, 1);
});

test('skillTargets 纳入配置 agent：opencode 系与 Claude 系按目录去重，自定义 skillsDir 生效', () => {
  const custom = tmp();
  const targets = skillTargets([
    { id: 'opencode', cmd: 'opencode' },
    { id: 'nga', cmd: 'nga', resume: 'opencode' },
    { id: 'claude', cmd: 'claude' },
    { id: 'codeagentcli', cmd: 'codeagentcli', resume: 'claude' },
    { id: 'mine', cmd: 'mine', skillsDir: custom },
  ]);
  const dirs = targets.map((t) => path.resolve(t.dir));
  assert.equal(new Set(dirs).size, dirs.length, '同一技能目录只保留一个目标');
  assert.ok(targets.some((t) => t.id === 'mine' && path.resolve(t.dir) === path.resolve(custom)));
  assert.equal(targets.filter((t) => t.id === 'opencode').length, 1);
  assert.equal(targets.filter((t) => t.id === 'claude').length, 1);
});

test('skillTargets 内置 pi：PI_CODING_AGENT_DIR 生效，目录存在才被检测', () => {
  const root = tmp();
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    const targets = skillTargets([]);
    const pi = targets.find((t) => t.id === 'pi');
    assert.equal(pi.dir, path.join(root, 'skills'));
    assert.ok(detectSkillTargets(targets).some((t) => t.id === 'pi'));
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
  }
});

test('skillTargets：配置里的 pi agent 复用同一个 pi skills 目录', () => {
  const root = tmp();
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    const targets = skillTargets([{ id: 'pi', cmd: 'pi', resume: 'pi' }]);
    const pi = targets.filter((t) => t.id === 'pi');
    assert.equal(pi.length, 1, '内置 pi 与配置 pi 去重');
    assert.equal(pi[0].dir, path.join(root, 'skills'));
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
  }
});

test('defaultSkillTarget 解析默认 agent 的 skills 目录，未装工具也纳入检测', () => {
  const custom = tmp();
  assert.equal(defaultSkillTarget({ id: 'mine', cmd: 'mine', skillsDir: custom }).dir, path.resolve(custom));
  const oc = defaultSkillTarget({ id: 'opencode', name: 'OpenCode', cmd: 'opencode' });
  assert.equal(oc.label, 'OpenCode');
  assert.ok(oc.dir.endsWith(path.join('skills')));
  const detected = detectSkillTargets([oc]);
  assert.equal(detected.length, 1);
  assert.equal(detected[0].id, 'opencode');
  assert.equal(defaultSkillTarget({ id: 'mystery', cmd: 'mystery' }), null);
});

test('autoInstallMissingSkills 检测到缺失自动补齐并返回最新状态', () => {
  const { targets } = fakeTargets();
  const src = tmp();
  writeSkill(src, 'ecc/a');
  writeSkill(src, 'gstack/b');

  const first = autoInstallMissingSkills({ sourceDirs: [src], targets });
  assert.equal(first.before.missing, 4, '两个目标各缺 2 个');
  assert.equal(first.install.installed, 4);
  assert.equal(first.status.missing, 0, '补齐后不再缺失');

  const again = autoInstallMissingSkills({ sourceDirs: [src], targets });
  assert.equal(again.install, null, '无缺失时不再执行安装');
  assert.equal(again.status.missing, 0);
});

test('readVoidSkills 多来源目录按 id 去重，先出现者优先', () => {
  const a = tmp();
  const b = tmp();
  writeSkill(a, 'ecc/a', 'from-a');
  writeSkill(a, 'ecc/b');
  writeSkill(b, 'ecc/a', 'from-b');
  const out = readVoidSkills([a, b]);
  assert.deepEqual(out.map((s) => s.id), ['ecc/a', 'ecc/b']);
  assert.ok(fs.readFileSync(path.join(out[0].dir, 'SKILL.md'), 'utf8').includes('from-a'));
});

test('isFirstRunForVersion：首次启动与升级到新版本返回 true，同版本再次启动返回 false', () => {
  const base = tmp();
  assert.equal(isFirstRunForVersion(base, 'v20260101_000000'), true, '无记录视为首次启动');
  markSkillsChecked(base, { version: 'v20260101_000000', missing: 0 });
  assert.equal(isFirstRunForVersion(base, 'v20260101_000000'), false, '同版本不是首次启动');
  assert.equal(isFirstRunForVersion(base, 'v20260202_000000'), true, '升级到新版本重新提示');
});

test('检测状态记录：写在 <baseDir>/.opencode/skills-checked.json，可重复读取', () => {
  const base = tmp();
  assert.equal(readSkillsChecked(base), null, '初始未检测');
  assert.equal(skillsStateFile(base), path.join(base, '.opencode', 'skills-checked.json'));
  const data = markSkillsChecked(base, { missing: 3, targets: [{ id: 'opencode', missing: 3 }] });
  assert.equal(data.missing, 3);
  const back = readSkillsChecked(base);
  assert.equal(back.missing, 3);
  assert.deepEqual(back.targets, [{ id: 'opencode', missing: 3 }]);
  assert.ok(Number.isFinite(back.checkedAt));
});
