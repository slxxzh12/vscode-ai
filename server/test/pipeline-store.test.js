import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPipelineRegistry } from '../pipeline/pipeline-store.js';

test('registry 增删查 + configStore（不再依赖 us-state）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const reg = createPipelineRegistry({ dir, logger: { warn() {} } });
  const e = reg.add({ name: 'A', solutionDir: 'D:/d', codeDir: 'D:/c' });
  assert.equal(reg.get(e.id).name, 'A');
  assert.equal(reg.stateStore, undefined);
  reg.configStore(e.id).write({ autoDev: true, autoMerge: false });
  assert.equal(reg.configStore(e.id).read().autoDev, true);
});
