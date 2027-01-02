import xtermHeadless from '@xterm/headless';
import serializeAddon from '@xterm/addon-serialize';

const { Terminal } = xtermHeadless;
const { SerializeAddon } = serializeAddon;

export const SCREEN_SCROLLBACK = 1000;

// 每个会话在服务端维护一份无头终端，记录当前完整屏幕状态。
// 全屏 TUI（agent CLI 等）持续输出光标定位/局部重绘的 diff，只回放环形缓冲区尾部时，
// 客户端清屏后无法还原画面（切页签后终端错乱/像没切换）。REPLAY 改为发送序列化后的完整屏幕快照。
export function createTerminalScreen({ cols = 80, rows = 24, scrollback = SCREEN_SCROLLBACK } = {}) {
  let term = new Terminal({
    cols: Math.max(2, cols | 0) || 80,
    rows: Math.max(1, rows | 0) || 24,
    scrollback,
    allowProposedApi: true,
    disableStdin: true,
  });
  const serialize = new SerializeAddon();
  term.loadAddon(serialize);
  let pending = 0;
  let waiters = [];
  let disposed = false;

  function drainWaiters() {
    if (pending > 0 || !waiters.length) return;
    const list = waiters;
    waiters = [];
    for (const resolve of list) resolve();
  }

  function write(data) {
    if (disposed || !data || !term) return;
    const text = typeof data === 'string' ? data : String(data);
    if (!text) return;
    pending += 1;
    try {
      term.write(text, () => {
        pending -= 1;
        drainWaiters();
      });
    } catch {
      pending -= 1;
      drainWaiters();
    }
  }

  function resize(c, r) {
    if (disposed || !term) return;
    try { term.resize(Math.max(2, c | 0) || 80, Math.max(1, r | 0) || 24); } catch { /* ignore */ }
  }

  // 等待已写入的字节全部解析完成（headless 的 write 是异步分片处理的）。
  function flush() {
    if (disposed || pending <= 0) return Promise.resolve();
    return new Promise((resolve) => { waiters.push(resolve); });
  }

  async function snapshot() {
    await flush();
    if (disposed || !term) return '';
    try { return serialize.serialize({ scrollback }); } catch { return ''; }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    pending = 0;
    drainWaiters();
    try { term?.dispose(); } catch { /* ignore */ }
    term = null;
  }

  return { write, resize, flush, snapshot, dispose };
}
