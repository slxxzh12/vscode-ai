import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listPlugins, readPlugin } from '../ai-site/plugins.js';
import { runJsPlugin } from '../ai-site/js-runner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const pluginsRoot = path.join(repoRoot, 'demo_plugins');

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

test('greetings 按 AI 工具网站插件体系加载（manifest + js-action）并写 SQLite', async () => {
  const items = listPlugins(pluginsRoot);
  const found = items.find((p) => p.name === 'greetings');
  assert.ok(found, 'greetings plugin should be listed');
  assert.equal(found.error, null);
  assert.equal(found.type, 'js-action');
  assert.deepEqual(found.fields.map((f) => f.key), ['greeting', 'employeeIds']);
  assert.equal(found.ui?.result?.type, 'table');

  const plugin = readPlugin(pluginsRoot, 'greetings');
  const siteDir = tmpDir('df-greetings-site-');
  const first = await runJsPlugin({
    plugin,
    payload: { body: { greeting: '你好', employeeIds: 'E9' } },
    user: { employeeId: 'E9', username: 'tester' },
    siteDir,
  });
  assert.equal(first.result.kind, 'json');
  assert.ok(first.result.json.items.some((x) => x.greeting === '你好' && x.employeeId === 'E9'));

  const second = await runJsPlugin({
    plugin,
    payload: { body: { greeting: '', employeeIds: 'E9' } },
    user: { employeeId: 'E9', username: 'tester' },
    siteDir,
  });
  assert.ok(second.result.json.items.some((x) => x.greeting === '你好' && x.user === 'tester'));

  const dbFile = path.join(siteDir, 'plugin-data', 'greetings', 'visits.db');
  assert.ok(fs.existsSync(dbFile));
});
