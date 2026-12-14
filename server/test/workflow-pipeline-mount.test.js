import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowPipelineMount } from '../workflow-pipeline/mount.js';
import { createStateStore } from '../workflow-pipeline/state.js';

function fakeRes() {
  const r = { code: 0, body: null };
  r.writeHead = (c) => { r.code = c; };
  r.end = (s) => { r.body = s ? JSON.parse(s) : null; };
  return r;
}
function req(method, url, body) {
  const chunks = body ? [Buffer.from(JSON.stringify(body))] : [];
  return {
    method, url,
    on: (ev, cb) => { if (ev === 'data') chunks.forEach(cb); if (ev === 'end') cb(); },
    destroy() {},
  };
}

test('GET state 与 POST run 入队 codegen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const state = createStateStore({ file: path.join(dir, 'state-repo_a.json') });
  state.write({ solutionDir: dir, baseline: [], revs: {}, items: { US1: { status: 'pending' } } });
  let enqueued = null;
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}),
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
      runDirFor: () => dir, reportPath: () => path.join(dir, 'r.md'), reportFileFor: () => 'r.md',
    },
    queue: { enqueueTask: async (task) => { enqueued = task; return { job: { jobId: 'j_1' } }; }, listJobs: async () => [] },
    engine: { refreshAll() {}, manualRun: async () => {} },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }), workflowsDir: dir, resolveBranchUser: () => 'u' });
  const res = fakeRes();
  await mount(req('GET', '/api/pipeline/state'), res);
  assert.equal(res.code, 200);
  assert.ok(res.body.items.US1);
  const res2 = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us: 'US1', head: '' }), res2);
  assert.equal(res2.code, 200);
  assert.equal(enqueued.type, 'codegen');
  assert.equal(enqueued.codegen.us, 'US1');
});
