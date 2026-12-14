import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSteps } from '../run-workflow-steps.mjs';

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
