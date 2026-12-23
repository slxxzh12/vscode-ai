import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAgentResult, readAgentResult, agentResultError } from '../agent-result.js';

test('parseAgentResult：固定格式 success/failed 与代码块包裹', () => {
  const ok = parseAgentResult('```json\n{"status":"success","summary":"done","details":"ok","artifacts":["a.txt"],"error":""}\n```');
  assert.equal(ok.valid, true);
  assert.equal(ok.ok, true);
  assert.equal(ok.data.summary, 'done');

  const failed = parseAgentResult(JSON.stringify({ status: 'failed', summary: 'bad', error: 'step2 broke' }));
  assert.equal(failed.valid, true);
  assert.equal(failed.ok, false);
  assert.equal(agentResultError(failed), 'step2 broke');

  assert.equal(parseAgentResult('{"status":"success","ok":false}').ok, false);
  assert.equal(parseAgentResult('{"status":"unknown"}').valid, false);
  assert.equal(parseAgentResult('not json').error, 'invalid-json');
  assert.equal(parseAgentResult('').error, 'empty');
});

test('readAgentResult：缺失返回 present=false，非法内容返回 invalid', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-ar-'));
  try {
    const missing = readAgentResult(path.join(dir, 'nope.json'));
    assert.equal(missing.present, false);
    assert.equal(missing.valid, false);
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{bad', 'utf8');
    const r = readAgentResult(bad);
    assert.equal(r.present, true);
    assert.equal(r.valid, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
