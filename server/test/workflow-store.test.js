import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowStore, readWorkflowsDir } from '../workflow-store.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfstore-')); }
function wf(id, label, stages) {
  return {
    id, label,
    stages: stages || [{ id: 's', label: 'S', group: '默认', prompts: ['p'] }],
  };
}
function dirs(dir) { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); }
function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort(); }

test('writeAll 生成 2 级（工作流/提示词.md），readAll 读回', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  const out = store.writeAll([wf('dev', '测试流', [
    { id: 's1', label: '基础', group: '需求', prompts: ['第一步', '第二步'] },
    { id: 's2', label: '代码', group: '开发交付', prompts: ['写代码'] },
  ])]);
  assert.equal(out.length, 1);
  assert.match(out[0].id, /^100_测试流$/);
  assert.equal(out[0].label, '测试流');
  const wfDir = path.join(dir, '100_测试流');
  assert.equal(dirs(wfDir).length, 0);
  const wfFiles = files(wfDir);
  assert.equal(wfFiles.length, 3);
  assert.match(wfFiles[0], /^100_/);
  assert.match(wfFiles[1], /^200_/);
  assert.equal(fs.readFileSync(path.join(wfDir, wfFiles[0]), 'utf8').trim(), '第一步');
  const again = store.readAll();
  assert.equal(again[0].stages.length, 3);
  assert.equal(again[0].stages[0].group, '');
  assert.equal(again[0].stages[0].prompts[0], '第一步');
});

test('同一个 group 下的多个阶段压平到工作流目录', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  store.writeAll([wf('a', 'A', [
    { id: 's1', label: 'S1', group: 'G', prompts: ['p1'] },
    { id: 's2', label: 'S2', group: 'G', prompts: ['p2'] },
  ])]);
  const wfDir = path.join(dir, dirs(dir)[0]);
  assert.equal(dirs(wfDir).length, 0);
  assert.deepEqual(files(wfDir).map((n) => n.replace(/^\d+_/, '')), ['S1.md', 'S2.md']);
  assert.deepEqual(store.readAll()[0].stages.map((s) => s.label), ['S1', 'S2']);
});

test('按文件夹数字前缀升序读取工作流', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  store.writeAll([
    wf('b', 'B', [{ id: 's', label: 'S', group: 'G', prompts: ['z', 'a'] }]),
    wf('a', 'A', [{ id: 's', label: 'S', group: 'G', prompts: ['p'] }]),
    wf('c', 'C', [{ id: 's', label: 'S', group: 'G', prompts: ['p'] }]),
  ]);
  assert.deepEqual(dirs(dir), ['100_B', '200_A', '300_C']);
  assert.deepEqual(store.readAll().map((w) => w.label), ['B', 'A', 'C']);
  assert.deepEqual(store.readAll()[0].stages.map((s) => s.prompts[0]), ['z', 'a']);
});

test('writeAll 删除不再存在的提示词', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  const one = store.writeAll([wf('a', 'A', [{ id: 's', label: 'S', group: 'G', prompts: ['keep', 'remove'] }])])[0];
  const wfDir = path.join(dir, one.id);
  assert.equal(files(wfDir).length, 2);
  store.writeAll([{ id: one.id, label: 'A', stages: [{ id: one.stages[0].id, label: 'S', group: 'G', prompts: ['keep'] }] }]);
  assert.equal(files(wfDir).length, 1);
  store.writeAll([{ id: one.id, label: 'A', stages: [] }]);
  assert.deepEqual(files(wfDir), []);
});

test('迁移旧 XML 文件为 2 级目录并删除 XML', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'dev.xml'), '<workflow id="dev" label="D"><stage id="s" label="S" group="需求"><prompt>p</prompt></stage></workflow>', 'utf8');
  const store = createWorkflowStore({ dir });
  assert.equal(files(dir).filter((n) => n.endsWith('.xml')).length, 0);
  const out = store.readAll();
  assert.equal(out.length, 1);
  assert.equal(out[0].label, 'D');
  assert.equal(out[0].stages[0].group, '');
  assert.equal(out[0].stages[0].prompts[0], 'p');
});

test('旧多级目录自动压平到工作流目录', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '100_W', '100_G', '200_S'), { recursive: true });
  fs.writeFileSync(path.join(dir, '100_W', '100_G', '200_S', '100_p.md'), 'p', 'utf8');
  const store = createWorkflowStore({ dir });
  const wfDir = path.join(dir, '100_W');
  assert.equal(dirs(wfDir).length, 0);
  assert.deepEqual(files(wfDir), ['100_200_100_p.md']);
  assert.equal(store.readAll()[0].stages[0].prompts[0], 'p');
});

test('addPrompt 在工作流目录追加提示词文件并去重', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  store.writeAll([wf('dev', '测试流', [{ id: 's1', label: '基础', group: '需求', prompts: ['第一步'] }])]);
  const w = store.readAll()[0];
  const stageId = w.stages[0].id;
  const wfDir = path.join(dir, w.id);
  assert.equal(store.addPrompt(w.id, stageId, '第二步').status, 'ok');
  assert.equal(files(wfDir).length, 2);
  assert.deepEqual(store.readAll()[0].stages.map((s) => s.prompts[0]), ['第一步', '第二步']);
  assert.equal(store.addPrompt(w.id, stageId, '  第二步  ').status, 'exists');
  assert.equal(files(wfDir).length, 2);
});

test('addPrompt 拒绝不存在/穿越的路径', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  store.writeAll([wf('dev', '测试流')]);
  const w = store.readAll()[0];
  assert.equal(store.addPrompt(w.id, 'no-such-stage', 'x').status, 'no-stage');
  assert.equal(store.addPrompt(w.id, '../../evil', 'x').status, 'no-stage');
  assert.equal(store.addPrompt('no-such-workflow', w.stages[0].id, 'x').status, 'no-stage');
});

test('updatePrompt 覆盖指定提示词文件', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  store.writeAll([wf('dev', '测试流', [{ id: 's1', label: '基础', group: '需求', prompts: ['第一步'] }])]);
  const w = store.readAll()[0];
  const stageId = w.stages[0].id;
  assert.equal(store.updatePrompt(w.id, stageId, 0, '新第一步').status, 'ok');
  assert.deepEqual(store.readAll()[0].stages[0].prompts, ['新第一步']);
  assert.equal(store.updatePrompt(w.id, stageId, 1, 'x').status, 'out-of-range');
  assert.equal(store.updatePrompt(w.id, stageId, 0, '   ').status, 'empty');
});

test('工作流语言：按语言子目录读取提示词，支持元数据覆盖与回退根目录', () => {
  const dir = tmp();
  const wfDir = path.join(dir, '100_Lang');
  fs.mkdirSync(path.join(wfDir, 'zh-CN'), { recursive: true });
  fs.mkdirSync(path.join(wfDir, 'en'), { recursive: true });
  fs.writeFileSync(path.join(wfDir, 'zh-CN', '100_步骤.md'), '中文提示', 'utf8');
  fs.writeFileSync(path.join(wfDir, 'en', '100_Step.md'), 'English prompt', 'utf8');
  // 指定请求语言时读取对应语言目录
  const zh = readWorkflowsDir(dir, null, { language: 'zh-CN' });
  assert.equal(zh[0].stages[0].prompts[0], '中文提示');
  const en = readWorkflowsDir(dir, null, { language: 'en' });
  assert.equal(en[0].stages[0].prompts[0], 'English prompt');
  // 工作流元数据可覆盖默认语言
  fs.writeFileSync(path.join(wfDir, '.workflow.json'), JSON.stringify({ language: 'en' }), 'utf8');
  const over = readWorkflowsDir(dir, null, { language: 'zh-CN' });
  assert.equal(over[0].language, 'en');
  assert.equal(over[0].stages[0].prompts[0], 'English prompt');
  // 语言目录缺失时回退根目录
  const store = createWorkflowStore({ dir: tmp() });
  store.writeAll([{ id: 'root', label: 'Root', stages: [{ id: 's', label: 'S', group: '', prompts: ['root prompt'] }] }]);
  assert.equal(store.readAll({ language: 'en' })[0].stages[0].prompts[0], 'root prompt');
});

test('readWorkflowsDir 从 .workflow.json 读取阶段 advance（全局与按文件）', () => {
  const dir = tmp();
  const wfDir = path.join(dir, '100_Req');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '200_Breakdown.md'), 'p1', 'utf8');
  fs.writeFileSync(path.join(wfDir, '300_Review.md'), 'p2', 'utf8');
  fs.writeFileSync(path.join(wfDir, '.workflow.json'), JSON.stringify({
    stages: { '200_Breakdown.md': { advance: 'manual' } },
  }), 'utf8');
  const wf = readWorkflowsDir(dir)[0];
  assert.equal(wf.stages[0].advance, 'manual');
  assert.equal(wf.stages[1].advance, undefined);
  fs.writeFileSync(path.join(wfDir, '.workflow.json'), JSON.stringify({ advance: 'manual' }), 'utf8');
  const all = readWorkflowsDir(dir)[0];
  assert.deepEqual(all.stages.map((s) => s.advance), ['manual', 'manual']);
});

test('setLanguage 写入 .workflow.json，writeAll 按语言落语言子目录', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  const out = store.writeAll([wf('w', 'W')])[0];
  store.setLanguage(out.id, 'en');
  assert.equal(store.languageOf(out.id), 'en');
  assert.equal(store.readAll({ language: 'zh-CN' })[0].language, 'en');
  const saved = store.writeAll([{ id: out.id, label: 'W', language: 'en', stages: [{ id: 's', label: 'S', group: '', prompts: ['hello'] }] }])[0];
  assert.equal(saved.language, 'en');
  const wfDir = path.join(dir, out.id);
  assert.ok(fs.existsSync(path.join(wfDir, 'en')));
  assert.deepEqual(store.readAll({ language: 'zh-CN' })[0].stages.map((s) => s.prompts[0]), ['hello']);
  store.setLanguage(out.id, '');
  assert.equal(store.languageOf(out.id), '');
});

test('migrateFromConfigXml 拆分 <workflows> 并从配置移除该段', () => {
  const dir = tmp();
  const cfg = path.join(tmp(), 'devflow.xml');
  const xml = '<?xml version="1.0"?>\n<devflow>\n  <server language="zh-CN" host="127.0.0.1" />\n  <agents default="opencode" />\n  <workflows>\n  <workflow id="dev" label="D"><stage id="s" label="S" group="需求"><prompt>p</prompt></stage></workflow>\n  </workflows>\n</devflow>\n';
  fs.writeFileSync(cfg, xml, 'utf8');
  const store = createWorkflowStore({ dir, configFile: cfg });
  assert.equal(store.migrateFromConfigXml(), true);
  assert.equal(store.readAll()[0].stages[0].group, '');
  const after = fs.readFileSync(cfg, 'utf8');
  assert.ok(!/<workflows\b/i.test(after));
  assert.ok(/<server\b/.test(after) && /<agents\b/.test(after));
});

test('tree/readFile 返回 2 级文件树和提示词内容', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  const out = store.writeAll([wf('a', 'A', [{ id: 's', label: 'S', group: 'G', prompts: ['第一段'] }])])[0];
  const tree = store.tree(out.id);
  assert.equal(tree.length, 1);
  const file = tree[0].children[0];
  assert.equal(file.type, 'file');
  assert.match(file.name, /\.md$/);
  assert.equal(tree[0].abs, path.join(dir, out.id));
  assert.equal(file.abs, path.join(dir, file.path));
  assert.equal(store.absPath(file.path), file.abs);
  assert.equal(store.readFile(file.path).trim(), '第一段');
  assert.throws(() => store.readFile('../x.md'));
  assert.throws(() => store.absPath('../x'));
  assert.throws(() => store.readFile(file.path.replace(/\.md$/, '.js')));
});

test('deleteFile 直接删除提示词文件，拒绝非 md/穿越/不存在', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  const out = store.writeAll([wf('a', 'A', [{ id: 's', label: 'S', group: 'G', prompts: ['p1', 'p2'] }])])[0];
  const tree = store.tree(out.id);
  const file = tree[0].children[0];
  const abs = path.join(dir, file.path);
  assert.ok(fs.existsSync(abs));
  store.deleteFile(file.path);
  assert.equal(fs.existsSync(abs), false);
  assert.equal(store.readAll()[0].stages.length, 1);
  assert.throws(() => store.deleteFile('../x.md'));
  assert.throws(() => store.deleteFile(file.path.replace(/\.md$/, '.js')));
  assert.throws(() => store.deleteFile(file.path));
});

test('目录已有文件夹时不迁移配置 XML', () => {
  const dir = tmp();
  const cfg = path.join(tmp(), 'devflow.xml');
  fs.writeFileSync(cfg, '<devflow><workflows><workflow id="x" label="X"><stage id="s" label="S"><prompt>p</prompt></stage></workflow></workflows></devflow>', 'utf8');
  const store = createWorkflowStore({ dir });
  store.writeAll([wf('keep', 'K')]);
  assert.equal(store.migrateFromConfigXml(), false);
  assert.deepEqual(store.readAll().map((w) => w.label), ['K']);
});

test('moveFile：提示词文件可移动，路径越界被拒绝', () => {
  const dir = tmp();
  const store = createWorkflowStore({ dir });
  const out = store.writeAll([wf('a', 'A', [
    { id: 's1', label: 'S1', group: 'G', prompts: ['p1'] },
    { id: 's2', label: 'S2', group: 'G', prompts: ['p2'] },
  ])]);
  const wfName = out[0].id;
  const srcFile = files(path.join(dir, wfName))[0];
  const from = `${wfName}/${srcFile}`;
  const to = `${wfName}/moved.md`;
  store.moveFile(from, to);
  assert.deepEqual(store.readAll()[0].stages.map((s) => s.label).sort(), ['S2', 'moved']);
  assert.throws(() => store.moveFile(to, '../x.md'), /bad-path/);
});

test('seedDir：同名工作流只解压一次，新增工作流会补入', () => {
  const seed = tmp();
  const seedStore = createWorkflowStore({ dir: seed });
  seedStore.writeAll([wf('a', 'A', [{ id: 's', label: 'S', group: 'G', prompts: ['原始'] }])]);

  const dir = tmp();
  const first = createWorkflowStore({ dir, seedDir: seed });
  assert.deepEqual(first.readAll().map((w) => w.label), ['A']);

  first.writeAll([wf('a', 'A', [{ id: 's', label: 'S', group: 'G', prompts: ['已改'] }])]);
  seedStore.writeAll([
    wf('a', 'A', [{ id: 's', label: 'S', group: 'G', prompts: ['原始'] }]),
    wf('b', 'B', [{ id: 's', label: 'S', group: 'G', prompts: ['新增'] }]),
  ]);

  const again = createWorkflowStore({ dir, seedDir: seed });
  const out = again.readAll();
  assert.deepEqual(out.map((w) => w.label).sort(), ['A', 'B']);
  assert.equal(out.filter((w) => w.label === 'A').length, 1);
  assert.equal(out.find((w) => w.label === 'A').stages[0].prompts[0], '已改');
  assert.equal(out.find((w) => w.label === 'B').stages[0].prompts[0], '新增');
});

test('seedDir：升级时删除旧多级默认工作流并替换为扁平结构', () => {
  const seed = tmp();
  const seedWf = path.join(seed, '100_A');
  fs.mkdirSync(seedWf, { recursive: true });
  fs.writeFileSync(path.join(seedWf, '200_new.md'), 'new\n', 'utf8');
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '100_A', '100_G', '100_S'), { recursive: true });
  fs.writeFileSync(path.join(dir, '100_A', '100_G', '100_S', '100_old.md'), 'old\n', 'utf8');
  const wfName = '100_A';
  assert.ok(fs.readdirSync(path.join(dir, wfName)).some((n) => fs.statSync(path.join(dir, wfName, n)).isDirectory()));
  const store = createWorkflowStore({ dir, seedDir: seed });
  const out = store.readAll().find((w) => w.label === 'A');
  assert.equal(out.stages[0].prompts[0], 'new');
  assert.equal(fs.readdirSync(path.join(dir, wfName)).filter((n) => fs.statSync(path.join(dir, wfName, n)).isDirectory()).length, 0);
});

test('readWorkflowsDir 只读扫描 .void/workflows，不写盘不迁移', () => {
  const root = tmp();
  const base = path.join(root, '.void', 'workflows');
  const writer = createWorkflowStore({ dir: base });
  writer.writeAll([wf('local', 'Local', [{ id: 's', label: 'Stage', group: 'Group', prompts: ['hello'] }])]);
  const before = fs.readdirSync(root).sort().join(',');
  const list = readWorkflowsDir(base);
  assert.equal(list.length, 1);
  assert.equal(list[0].label, 'Local');
  assert.deepEqual(list[0].stages[0].prompts, ['hello']);
  assert.equal(fs.readdirSync(root).sort().join(','), before);
});

test('readWorkflowsDir：2 级扁平结构（工作流目录下直接放 md）也支持', () => {
  const base = tmp();
  const wfDir = path.join(base, '200_测试工作流');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_200_100_测试范围.md'), 'first prompt\n', 'utf8');
  fs.writeFileSync(path.join(wfDir, '100_300_100_执行验证.md'), 'second prompt\n', 'utf8');
  const list = readWorkflowsDir(base);
  assert.equal(list.length, 1);
  assert.equal(list[0].label, '测试工作流');
  assert.deepEqual(list[0].stages.map((s) => s.label), ['测试范围', '执行验证']);
  assert.deepEqual(list[0].stages.map((s) => s.group), ['', '']);
  assert.deepEqual(list[0].stages.map((s) => s.prompts), [['first prompt'], ['second prompt']]);
});

test('seed:false 不把默认工作流复制进目标目录（编辑器操作 .void 时用）', () => {
  const seed = tmp();
  createWorkflowStore({ dir: seed }).writeAll([wf('a', 'A')]);
  const dir = tmp();
  createWorkflowStore({ dir, seedDir: seed, seed: false });
  assert.deepEqual(createWorkflowStore({ dir }).readAll().map((w) => w.label), []);
});

test('migrateOldLayout 保留 <工作流>/<子流>/*.md（不压平、不删除）', () => {
  const dir = tmp();
  const sub = path.join(dir, '200_W', '300_子流');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, '100_a.md'), 'a', 'utf8');
  createWorkflowStore({ dir });
  const wfDir = path.join(dir, '200_W');
  assert.ok(dirs(wfDir).includes('300_子流'), '子工作流目录应保留');
  assert.ok(fs.existsSync(path.join(sub, '100_a.md')), '子工作流步骤应保留');
  assert.deepEqual(files(wfDir), [], '不应生成压平文件');
});
