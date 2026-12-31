import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuditLog } from '../audit-log.js';

test('record 追加写入，query 过滤/倒序/分页', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-audit-'));
  const file = path.join(dir, 'logs', 'audit.log');
  const audit = createAuditLog({ file });
  audit.record({ ts: 1000, actor: { employeeId: 'E1', username: 'alice', via: 'embed' }, ip: '10.0.0.2', action: 'POST /api/pipeline/config', target: { type: 'api', id: '/api/pipeline/config', name: '' }, result: 'ok' });
  audit.record({ ts: 2000, actor: { employeeId: 'E2', username: 'bob', via: 'local' }, ip: '127.0.0.1', action: 'POST /api/pipeline/upload-plan', target: { type: 'api', id: '/api/pipeline/upload-plan', name: 'US1' }, result: 'error', error: 'bad-us' });
  const all = audit.query({ pageSize: 10 });
  assert.equal(all.total, 2);
  assert.equal(all.logs[0].actor.employeeId, 'E2');
  const byActor = audit.query({ actor: 'alice' });
  assert.equal(byActor.total, 1);
  assert.equal(byActor.logs[0].actor.username, 'alice');
  const byAction = audit.query({ action: 'upload-plan' });
  assert.equal(byAction.total, 1);
  assert.equal(byAction.logs[0].result, 'error');
  const page2 = audit.query({ page: 2, pageSize: 1 });
  assert.equal(page2.logs.length, 1);
  assert.equal(page2.logs[0].actor.employeeId, 'E1');
});

test('文件不存在时 query 返回空列表且不抛错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-audit-empty-'));
  const audit = createAuditLog({ file: path.join(dir, 'audit.log'), logger: { warn() {} } });
  assert.deepEqual(audit.query(), { logs: [], total: 0, page: 1, pageSize: 20 });
});
