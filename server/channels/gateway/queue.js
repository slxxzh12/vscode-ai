import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, file);
}

// 耐崩溃的待处理消息队列：守护进程收到消息先落盘，server 重启后继续消费并 ack。
// 所有操作都在守护进程单线程内同步完成，不存在并发写覆盖。
export function createInbox(dir) {
  const base = path.join(dir, 'gateway');
  const file = path.join(base, 'inbox.json');
  fs.mkdirSync(base, { recursive: true });

  let data = {};
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
    }
  } catch { data = {}; }

  const waiters = new Map();
  const listeners = new Set();

  function persist() {
    try { writeJsonAtomic(file, data); } catch { /* ignore */ }
  }

  function listRaw(channel) {
    const list = data[channel];
    return Array.isArray(list) ? list : [];
  }

  function append(channel, msg) {
    const ch = String(channel || '').trim();
    if (!ch) return null;
    const qid = `${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
    const item = { qid, ts: Date.now(), msg: msg && typeof msg === 'object' ? msg : {} };
    const list = listRaw(ch).slice();
    list.push(item);
    data[ch] = list;
    persist();
    const waitersCh = waiters.get(ch);
    if (waitersCh) {
      waiters.delete(ch);
      for (const w of waitersCh) { try { w(); } catch { /* ignore */ } }
    }
    for (const fn of listeners) { try { fn(ch, item); } catch { /* ignore */ } }
    return item;
  }

  function list(channel) {
    return listRaw(String(channel || '').trim()).map((it) => ({ ...it }));
  }

  function ack(channel, ids) {
    const ch = String(channel || '').trim();
    const drop = new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '')));
    if (!ch || !drop.size) return 0;
    const before = listRaw(ch);
    const after = before.filter((it) => !drop.has(String(it.qid || '')));
    const removed = before.length - after.length;
    if (removed) {
      data[ch] = after;
      persist();
    }
    return removed;
  }

  function wait(channel, timeoutMs = 20000) {
    const ch = String(channel || '').trim();
    if (!ch) return Promise.resolve([]);
    if (listRaw(ch).length) return Promise.resolve(list(ch));
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const listWaiters = waiters.get(ch);
        if (listWaiters) {
          const idx = listWaiters.indexOf(finish);
          if (idx >= 0) listWaiters.splice(idx, 1);
          if (!listWaiters.length) waiters.delete(ch);
        }
        resolve(list(ch));
      };
      const timer = setTimeout(finish, Math.max(0, Number(timeoutMs) || 0));
      timer.unref?.();
      const arr = waiters.get(ch) || [];
      arr.push(finish);
      waiters.set(ch, arr);
    });
  }

  function wakeAll() {
    for (const [ch, arr] of [...waiters.entries()]) {
      waiters.delete(ch);
      for (const w of arr) { try { w(); } catch { /* ignore */ } }
    }
  }

  return {
    file,
    append,
    list,
    ack,
    wait,
    wakeAll,
    counts: () => Object.fromEntries(Object.keys(data).map((ch) => [ch, listRaw(ch).length])),
    onAppend: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
