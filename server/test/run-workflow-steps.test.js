import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSteps, runAgentStep } from '../run-workflow-steps.mjs';

test('buildSteps：按 until 截止并注入 context', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rws-')), '100_wf');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '100_A.md'), 'AAA');
  fs.writeFileSync(path.join(dir, '200_提交代码.md'), 'COMMIT');
  fs.writeFileSync(path.join(dir, '300_Z.md'), 'ZZZ');
  const steps = buildSteps(path.dirname(dir), '100_wf', { until: '提交代码', context: 'CTX-US' });
  assert.equal(steps.length, 1);
  assert.match(steps[0].prompt, /CTX-US/);
  assert.match(steps[0].prompt, /AAA/);
  assert.equal(steps[0].stage, 'A');
});

test('runAgentStep：空闲超时自动重启同一步直到完成', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rws-idle-'));
  const counter = path.join(dir, 'count.txt');
  const script = `
    const fs = require('node:fs');
    const f = ${JSON.stringify(counter)};
    let n = 0; try { n = Number(fs.readFileSync(f, 'utf8')) || 0; } catch {}
    n += 1; fs.writeFileSync(f, String(n));
    if (n === 1) { console.log('first-run'); setTimeout(() => {}, 10000); }
    else { console.log('second-run'); process.exit(0); }
  `;
  const chunks = [];
  const out = { write: (c) => { chunks.push(String(c)); return true; } };
  const err = { write: () => true };
  try {
    const r = await runAgentStep({
      agent: process.execPath, args: ['-e', script], cwd: dir, label: '第 1 步',
      idleMs: 150, maxRestarts: 2, out, err,
    });
    assert.equal(r.status, 0);
    assert.equal(r.restarts, 1);
    assert.equal(fs.readFileSync(counter, 'utf8').trim(), '2');
    assert.ok(chunks.join('').includes('空闲超时'));
    assert.ok(chunks.join('').includes('second-run'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
