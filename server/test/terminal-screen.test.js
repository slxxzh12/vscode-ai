import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTerminalScreen } from '../terminal-screen.js';

test('terminal screen：局部 diff 流快照可还原完整屏幕', async () => {
  const src = createTerminalScreen({ cols: 40, rows: 6 });
  src.write('\x1b[2J\x1b[2;1HHEADER-LINE\x1b[3;1Hsecond line');
  for (let i = 0; i < 50; i += 1) src.write(`\x1b[5;${(i % 10) + 1}H*`);
  const snap = await src.snapshot();
  assert.ok(snap.includes('HEADER-LINE'));
  const restored = createTerminalScreen({ cols: 40, rows: 6 });
  restored.write(snap);
  const restoredSnap = await restored.snapshot();
  assert.ok(restoredSnap.includes('HEADER-LINE'));
  assert.ok(restoredSnap.includes('second line'));
  assert.ok(restoredSnap.includes('*********'));
  src.dispose();
  restored.dispose();
});

test('terminal screen：snapshot 等待异步写入解析完成', async () => {
  const screen = createTerminalScreen({ cols: 30, rows: 4 });
  let done = false;
  screen.write('\x1b[2J\x1b[Hpending-line');
  const p = screen.snapshot().then((s) => { done = true; return s; });
  assert.equal(done, false);
  const snap = await p;
  assert.ok(snap.includes('pending-line'));
  screen.dispose();
});

test('terminal screen：resize 后按新尺寸快照', async () => {
  const screen = createTerminalScreen({ cols: 20, rows: 3 });
  screen.write('\x1b[2J\x1b[Habc');
  screen.resize(50, 8);
  const snap = await screen.snapshot();
  assert.ok(snap.includes('abc'));
  screen.dispose();
  const after = await screen.snapshot();
  assert.equal(after, '');
});

test('terminal screen：dispose 后 write/snapshot 安全', async () => {
  const screen = createTerminalScreen({ cols: 20, rows: 3 });
  screen.dispose();
  screen.write('ignored');
  screen.resize(30, 4);
  assert.equal(await screen.snapshot(), '');
  screen.dispose();
});
