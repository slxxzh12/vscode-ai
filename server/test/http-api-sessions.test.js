import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpApi } from '../http-api.js';

function call(handler, path) {
  return new Promise((resolve) => {
    const req = { url: path, method: 'GET', headers: {} };
    const res = {
      statusCode: 0, body: '',
      writeHead(code) { this.statusCode = code; return this; },
      end(body) { this.body = body || ''; resolve(this); },
    };
    handler(req, res);
  });
}

test('GET /api/sessions 返回账本会话', async () => {
  const sessionLedger = { read: () => ({ sessions: [{ id: 's1', name: 'A', state: 'exited' }] }) };
  const handler = createHttpApi({ projects: { listProjects: () => [] }, sessionLedger });
  const res = await call(handler, '/api/sessions');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body).sessions.map((s) => s.id), ['s1']);
});

test('GET /api/sessions 标记工作目录是否存在', async () => {
  const cwd = process.cwd();
  const missing = `${cwd}__not_exists__`;
  const sessionLedger = {
    read: () => ({
      sessions: [
        { id: 's1', name: 'A', state: 'exited', cwd },
        { id: 's2', name: 'B', state: 'exited', cwd: missing },
      ],
    }),
  };
  const handler = createHttpApi({ projects: { listProjects: () => [] }, sessionLedger });
  const res = await call(handler, '/api/sessions');
  const sessions = JSON.parse(res.body).sessions;
  assert.equal(sessions[0].cwdExists, true);
  assert.equal(sessions[1].cwdExists, false);
});

test('GET /api/sessions/memory 返回活动会话内存', async () => {
  const sessionManager = { live: () => [{ id: 's1', pty: { pid: 1 } }] };
  const sessionMemory = async () => ({ s1: { bytes: 1234, processes: 2 } });
  const handler = createHttpApi({ projects: { listProjects: () => [] }, sessionManager, sessionMemory });
  const res = await call(handler, '/api/sessions/memory');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body).memory, { s1: { bytes: 1234, processes: 2 } });
});
