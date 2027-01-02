import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseDevflowConfig, serializeDevflowConfig,
  loadDevflowConfig, ensureConfigFile, updateServerAttrs, buildDefaultConfig,
  validateWorkflows, updateWorkflows, resolveActiveConfigFile, ensureBuiltinAgents,
  removeRetiredAgents, updateAgentsDefault, setDefaultAgent, updateAgents, DEFAULT_AGENTS,
} from '../devflow-config.js';
import { createWorkflowSeedStore } from '../workflow-seed.js';

function tmpFile() { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'devcfg-')), 'devflow.xml'); }
function tmpSeedStore() { return createWorkflowSeedStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'devcfg-')), 'void.db'), logger: { warn() {} } }); }

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<!-- keep me -->
<devflow>
  <server port="4123" language="en" />
  <agents default="nga">
    <agent id="opencode" name="OpenCode" cmd="opencode" />
    <agent id="nga" name="nga" cmd="nga.cmd" />
  </agents>
  <workflows>
    <workflow id="dev" label="Dev">
      <stage id="design" label="Design" group="G"><prompt>p1</prompt><prompt>p2</prompt></stage>
    </workflow>
  </workflows>
</devflow>`;

test('parseDevflowConfig 解析 server/agents/workflows', () => {
  const c = parseDevflowConfig(SAMPLE);
  assert.equal(c.server.language, 'en');
  assert.equal(c.server.port, undefined, '端口不再来自 XML');
  assert.equal(c.agents.default, 'nga');
  assert.deepEqual(c.agents.list.map((a) => a.id), ['opencode', 'nga']);
  assert.equal(c.workflows.length, 1);
  assert.equal(c.workflows[0].id, 'dev');
  assert.deepEqual(c.workflows[0].stages[0].prompts, ['p1', 'p2']);
});

test('parseDevflowConfig 非法/缺失回落英文', () => {
  const c = parseDevflowConfig('<devflow><server port="abc" language="fr"/></devflow>');
  assert.equal(c.server.language, 'en');
  assert.equal(c.agents.default, 'opencode');
});

test('parseDevflowConfig language="auto" 跟随机器语言', () => {
  const c = parseDevflowConfig('<devflow><server language="auto" /></devflow>');
  assert.ok(['zh-CN', 'en'].includes(c.server.language));
});

test('serialize → parse 往返一致', () => {
  const cfg = buildDefaultConfig();
  const xml = serializeDevflowConfig(cfg);
  const back = parseDevflowConfig(xml);
  assert.deepEqual(back.agents.list.map((a) => a.id), cfg.agents.list.map((a) => a.id));
  assert.equal(back.workflows[0].id, cfg.workflows[0].id);
});

test('launchArgs 解析/序列化与 updateAgents 保存（保留其它属性）', () => {
  const f = tmpFile();
  fs.writeFileSync(f, `<?xml version="1.0" encoding="UTF-8"?>
<devflow>
  <server language="zh-CN" host="0.0.0.0" />
  <agents default="nga">
    <agent id="nga" name="nga" cmd="nga" resume="opencode" launchArgs="--auto" statsCmd="nga stats --days {days}" />
    <agent id="opencode" name="OpenCode" cmd="opencode" />
  </agents>
</devflow>`, 'utf8');
  const c = parseDevflowConfig(fs.readFileSync(f, 'utf8'));
  assert.equal(c.agents.list[0].launchArgs, '--auto');
  assert.match(serializeDevflowConfig(c), /launchArgs="--auto"/);

  const r = updateAgents(f, [
    { id: 'nga', name: 'nga2', cmd: 'nga', launchArgs: '--dangerously-skip-permissions' },
    { id: 'opencode', name: 'OpenCode', cmd: 'opencode' },
    { id: 'new', name: 'New', cmd: 'newcmd', launchArgs: '' },
  ]);
  assert.equal(r.default, 'nga');
  assert.deepEqual(r.list.map((a) => a.id), ['nga', 'opencode', 'new']);
  const back = loadDevflowConfig(f);
  const nga = back.agents.list.find((a) => a.id === 'nga');
  assert.equal(nga.name, 'nga2');
  assert.equal(nga.launchArgs, '--dangerously-skip-permissions');
  assert.equal(nga.resume, 'opencode', '保留已有属性');
  assert.equal(nga.statsCmd, 'nga stats --days {days}');
  assert.equal(back.agents.list.find((a) => a.id === 'new').launchArgs, undefined);
  assert.throws(() => updateAgents(f, []), (e) => e.code === 'bad-agents');
});

test('opencode downloadUrl 走配置（缺省回退内置默认值）', () => {
  const custom = 'https://mirror.test/opencode.zip';
  const c = parseDevflowConfig(`<devflow><opencode downloadUrl="${custom}" /></devflow>`);
  assert.equal(c.opencode.downloadUrl, custom);
  assert.match(serializeDevflowConfig(c), /<opencode downloadUrl="https:\/\/mirror\.test\/opencode\.zip" \/>/);
  assert.equal(parseDevflowConfig('<devflow></devflow>').opencode.downloadUrl, buildDefaultConfig().opencode.downloadUrl);
});

test('ensureConfigFile 缺失时生成默认，二次不覆盖', () => {
  const f = tmpFile();
  assert.equal(ensureConfigFile(f), true);
  assert.equal(fs.existsSync(f), true);
  assert.equal(ensureConfigFile(f), false);
});

test('默认 Agent 列表不再包含 pi、codeagent 与 codex 且按名称字母序', () => {
  const names = DEFAULT_AGENTS.map((a) => a.name);
  assert.deepEqual(names, ['claude', 'codeagentcli', 'nga', 'OpenCode']);
  assert.ok(!DEFAULT_AGENTS.some((a) => a.id === 'pi'));
  assert.ok(!DEFAULT_AGENTS.some((a) => a.id === 'codeagent'));
  assert.ok(!DEFAULT_AGENTS.some((a) => a.id === 'codex'));
});

test('ensureBuiltinAgents 把缺失的内置 agent 追加到 <agents>，保留其余内容', () => {
  const f = tmpFile();
  fs.writeFileSync(f, SAMPLE, 'utf8');
  const added = ensureBuiltinAgents(f);
  assert.ok(added.includes('claude'), '补上 claude');
  assert.ok(added.includes('codeagentcli'), '补上 codeagentcli');
  assert.ok(!added.includes('pi'), '不再补 pi');
  const xml = fs.readFileSync(f, 'utf8');
  assert.doesNotMatch(xml, /<agent id="pi"/);
  assert.ok(xml.includes('<!-- keep me -->'));
  assert.match(xml, /<agents default="nga">/);
  assert.ok(xml.includes('<agent id="opencode" name="OpenCode" cmd="opencode" />'), '已有 agent 不重复');
  assert.equal(ensureBuiltinAgents(f).length, 0, '二次调用不重复追加');
});

test('removeRetiredAgents 从活动配置中删除已下线的 pi、codeagent、claudecode 与 codex', () => {
  const f = tmpFile();
  const seed = SAMPLE.replace('</agents>', '    <agent id="pi" name="Pi" cmd="pi" resume="pi" />\n    <agent id="codeagent" name="codeagent" cmd="codeagent" resume="claude" />\n    <agent id="claudecode" name="ClaudeCode" cmd="claude" resume="claude" />\n    <agent id="codex" name="Codex" cmd="codex.cmd" />\n  </agents>');
  fs.writeFileSync(f, seed, 'utf8');
  assert.deepEqual(removeRetiredAgents(f), ['pi', 'codeagent', 'claudecode', 'codex']);
  const xml = fs.readFileSync(f, 'utf8');
  assert.doesNotMatch(xml, /<agent id="pi"/);
  assert.doesNotMatch(xml, /<agent id="codeagent"/);
  assert.doesNotMatch(xml, /<agent id="claudecode"/);
  assert.doesNotMatch(xml, /<agent id="codex"/);
  assert.ok(xml.includes('<agent id="opencode" name="OpenCode" cmd="opencode" />'), '其它 agent 保留');
  assert.deepEqual(removeRetiredAgents(f), [], '二次调用无改动');
});

test('resolveActiveConfigFile 对已存在的活动配置补齐内置 agent 并移除已下线 agent', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'devcfg-active-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devcfg-home-'));
  const prev = process.env.DEVFLOW_DATA_HOME;
  process.env.DEVFLOW_DATA_HOME = home;
  try {
    const port = 45678;
    const dir = path.join(home, 'ports', String(port), 'downloads');
    fs.mkdirSync(dir, { recursive: true });
    const seed = SAMPLE.replace('</agents>', '    <agent id="pi" name="Pi" cmd="pi" resume="pi" />\n  </agents>');
    fs.writeFileSync(path.join(dir, 'devflow.xml'), seed, 'utf8');
    const file = resolveActiveConfigFile(base, port);
    const c = parseDevflowConfig(fs.readFileSync(file, 'utf8'));
    assert.ok(c.agents.list.some((a) => a.id === 'claude'));
    assert.ok(!c.agents.list.some((a) => a.id === 'pi'));
  } finally {
    if (prev === undefined) delete process.env.DEVFLOW_DATA_HOME;
    else process.env.DEVFLOW_DATA_HOME = prev;
  }
});

test('updateServerAttrs 只写 language/host，不再写 port，且保留注释', () => {
  const f = tmpFile();
  fs.writeFileSync(f, SAMPLE, 'utf8');
  const next = updateServerAttrs(f, { language: 'zh-CN', host: '0.0.0.0' });
  assert.deepEqual(next, { language: 'zh-CN', host: '0.0.0.0' });
  const xml = fs.readFileSync(f, 'utf8');
  assert.doesNotMatch(xml, /<server[^>]*\bport=/, 'XML 不应再写 port 属性');
  assert.match(xml, /<server language="zh-CN" host="0\.0\.0\.0" \/>/);
  assert.ok(xml.includes('<!-- keep me -->'), '注释保留');
  assert.ok(xml.includes('nga.cmd'), '其余内容保留');
});

test('loadDevflowConfig 文件缺失返回默认（语言跟随机器）', () => {
  const c = loadDevflowConfig(tmpFile());
  assert.ok(['zh-CN', 'en'].includes(c.server.language));
  assert.ok(c.agents.list.length >= 1);
});

test('validateWorkflows 规整字段并过滤空提示语', () => {
  const out = validateWorkflows([
    { id: 'dev', label: '开发', stages: [{ id: 's1', label: '阶段', group: 'g', prompts: ['a', '  ', 'b'] }] },
  ]);
  assert.equal(out[0].id, 'dev');
  assert.equal(out[0].stages[0].prompts.length, 2);
});

test('validateWorkflows 非数组抛错', () => {
  assert.throws(() => validateWorkflows(null), /array/);
});

test('updateWorkflows 覆盖 <workflows> 且保留 server/agents', () => {
  const f = tmpFile();
  ensureConfigFile(f);
  updateServerAttrs(f, { language: 'en' });
  const saved = updateWorkflows(f, [
    { id: 'doc', label: '文档流', stages: [{ id: 'scan', label: '盘点', prompts: ['请盘点'] }] },
  ]);
  assert.equal(saved.length, 1);
  const c = loadDevflowConfig(f);
  assert.equal(c.server.language, 'en');
  assert.equal(c.workflows[0].id, 'doc');
  assert.ok(c.agents.list.some((a) => a.id === 'opencode'));
});

function withDataHome(fn) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-data-'));
  const prev = process.env.DEVFLOW_DATA_HOME;
  process.env.DEVFLOW_DATA_HOME = data;
  try { return fn(data); }
  finally {
    if (prev === undefined) delete process.env.DEVFLOW_DATA_HOME; else process.env.DEVFLOW_DATA_HOME = prev;
  }
}

test('resolveActiveConfigFile 首次从模板复制到 ports/<端口>/downloads', () => {
  withDataHome((data) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-root-'));
    fs.mkdirSync(path.join(root, 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config', 'devflow.xml'), SAMPLE, 'utf8');
    const active = resolveActiveConfigFile(root, 22222);
    assert.equal(active, path.join(data, 'ports', '22222', 'downloads', 'devflow.xml'));
    const got = fs.readFileSync(active, 'utf8');
    assert.ok(got.includes('<!-- keep me -->'), '模板内容已复制');
    assert.ok(got.includes('<agent id="opencode" name="OpenCode" cmd="opencode" />'));
    assert.ok(got.includes('<agent id="nga" name="nga" cmd="nga.cmd" />'));
    assert.ok(got.includes('<agent id="codeagentcli" name="codeagentcli" cmd="codeagentcli" resume="claude" />'), '缺失的内置 agent 自动补齐');
    assert.ok(!got.includes('<agent id="pi"'), '不再补齐已下线的 pi');
  });
});

test('resolveActiveConfigFile 已存在则不覆盖', () => {
  withDataHome(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-root-'));
    fs.mkdirSync(path.join(root, 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config', 'devflow.xml'), SAMPLE, 'utf8');
    const first = resolveActiveConfigFile(root, 22222);
    fs.writeFileSync(first, '<devflow><server port="9999" language="en"/></devflow>', 'utf8');
    const second = resolveActiveConfigFile(root, 22222);
    assert.equal(second, first);
    assert.match(fs.readFileSync(second, 'utf8'), /port="9999"/);
  });
});

test('resolveActiveConfigFile 模板缺失写入内置默认', () => {
  withDataHome(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-root-'));
    const active = resolveActiveConfigFile(root, 22222);
    const c = loadDevflowConfig(active);
    assert.equal(c.agents.list.length, buildDefaultConfig().agents.list.length);
    assert.ok(c.workflows.length >= 1);
  });
});

test('resolveActiveConfigFile 目录不可创建时抛错', () => {
  withDataHome((data) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-root-'));
    fs.mkdirSync(path.join(data, 'ports'), { recursive: true });
    fs.writeFileSync(path.join(data, 'ports', '22222'), 'not-a-dir', 'utf8');   // 占位成文件 → mkdir 失败
    assert.throws(() => resolveActiveConfigFile(root, 22222));
  });
});

test('updateWorkflows 刷新工作流种子并在内容变化时递增 version', () => {
  const f = tmpFile();
  const seed = tmpSeedStore();
  ensureConfigFile(f);
  updateWorkflows(f, [{ id: 'w1', label: 'W1', stages: [{ id: 's', label: 'S', prompts: ['p'] }] }], seed);
  const s1 = seed.read();
  assert.equal(s1.version, 1);
  assert.ok(s1.workflows.some((w) => w.id === 'w1'));
  updateWorkflows(f, [{ id: 'w1', label: 'W1x', stages: [{ id: 's', label: 'S', prompts: ['p'] }] }], seed);
  assert.equal(seed.read().version, 2);
  seed.close();
});

test('parse/serialize 支持 agent skillsDir 属性', () => {
  const xml = `<devflow>
  <agents default="nga">
    <agent id="nga" name="nga" cmd="nga.cmd" skillsDir="/opt/nga/skills" />
  </agents>
</devflow>`;
  const c = parseDevflowConfig(xml);
  assert.equal(c.agents.list[0].skillsDir, '/opt/nga/skills');
  const out = serializeDevflowConfig({ ...buildDefaultConfig(), agents: c.agents });
  assert.match(out, /skillsDir="\/opt\/nga\/skills"/);
  const back = parseDevflowConfig(out);
  assert.equal(back.agents.list[0].skillsDir, '/opt/nga/skills');
});

test('serialize 未配置 skillsDir 时不输出该属性', () => {
  const out = serializeDevflowConfig(buildDefaultConfig());
  assert.doesNotMatch(out, /skillsDir=/);
});

test('parseDevflowConfig 解析 agents chosen（缺省 false / chosen="1" 为 true）', () => {
  assert.equal(parseDevflowConfig(SAMPLE).agents.chosen, false);
  const c = parseDevflowConfig('<devflow><agents default="opencode" chosen="1"><agent id="opencode" name="OpenCode" cmd="opencode" /></agents></devflow>');
  assert.equal(c.agents.chosen, true);
});

test('serializeDevflowConfig 仅 chosen=true 时输出 chosen 属性', () => {
  assert.doesNotMatch(serializeDevflowConfig(buildDefaultConfig()), /chosen=/);
  const cfg = buildDefaultConfig();
  const out = serializeDevflowConfig({ ...cfg, agents: { default: 'opencode', list: cfg.agents.list, chosen: true } });
  assert.match(out, /<agents default="opencode" chosen="1">/);
  assert.equal(parseDevflowConfig(out).agents.chosen, true);
});

test('updateAgentsDefault 改写 default/chosen 且保留其余内容', () => {
  const f = tmpFile();
  fs.writeFileSync(f, SAMPLE, 'utf8');
  const r = updateAgentsDefault(f, 'opencode');
  assert.deepEqual(r, { default: 'opencode', chosen: true });
  const xml = fs.readFileSync(f, 'utf8');
  assert.match(xml, /<agents default="opencode" chosen="1">/);
  assert.ok(xml.includes('<!-- keep me -->'), '注释保留');
  assert.ok(xml.includes('<workflow id="dev"'), '工作流保留');
  const c = parseDevflowConfig(xml);
  assert.equal(c.agents.default, 'opencode');
  assert.equal(c.agents.chosen, true);
  assert.deepEqual(c.agents.list.map((a) => a.id), ['opencode', 'nga'], 'agent 列表保留');
});

test('setDefaultAgent 校验未知 id 抛 bad-agent，合法则写盘', () => {
  const f = tmpFile();
  fs.writeFileSync(f, SAMPLE, 'utf8');
  assert.equal(setDefaultAgent(f, 'nga').default, 'nga');
  assert.equal(parseDevflowConfig(fs.readFileSync(f, 'utf8')).agents.chosen, true);
  assert.throws(() => setDefaultAgent(f, 'nope'), (e) => e.code === 'bad-agent');
});

test('validateWorkflows 透传非 0 priority（0/缺失不产生键）', () => {
  const out = validateWorkflows([
    { id: 'a', label: 'A', priority: 3, stages: [{ id: 's', label: 'S', prompts: ['p'] }] },
    { id: 'b', label: 'B', priority: 0, stages: [{ id: 's', label: 'S', prompts: ['p'] }] },
    { id: 'c', label: 'C', stages: [{ id: 's', label: 'S', prompts: ['p'] }] },
  ]);
  assert.equal(out[0].priority, 3);
  assert.equal('priority' in out[1], false);
  assert.equal('priority' in out[2], false);
});
