// Markdown PPT 封面指针微交互：
// 在封面内监听 pointermove，用 rAF 节流写入 --df-cover-mx / --df-cover-my（0~1），
// 驱动 CSS 聚光与轻微视差；粗指针（触屏）与 prefers-reduced-motion 下不挂监听。

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.5;
  return Math.min(1, Math.max(0, n));
}

/**
 * 把指针客户端坐标归一化到封面矩形内的 0~1。
 * @param {number} clientX
 * @param {number} clientY
 * @param {{ left?: number, top?: number, width?: number, height?: number }} rect
 * @returns {{ x: number, y: number }}
 */
export function normalizeCoverPointer(clientX, clientY, rect) {
  const left = Number(rect && rect.left) || 0;
  const top = Number(rect && rect.top) || 0;
  const width = Number(rect && rect.width) || 0;
  const height = Number(rect && rect.height) || 0;
  if (!(width > 0) || !(height > 0)) return { x: 0.5, y: 0.5 };
  return {
    x: clamp01((Number(clientX) - left) / width),
    y: clamp01((Number(clientY) - top) / height),
  };
}

function mediaMatches(win, query) {
  try {
    return typeof win.matchMedia === 'function' && win.matchMedia(query).matches;
  } catch {
    return false;
  }
}

/**
 * 给封面挂载指针微交互，返回清理函数。
 * @param {ParentNode | Element | null | undefined} root 封面容器或其祖先（如 .df-ppt-body）
 * @returns {() => void}
 */
export function attachCoverFx(root) {
  const el = root && typeof root === 'object'
    ? (root.classList && root.classList.contains('df-ppt-cover')
      ? root
      : (typeof root.querySelector === 'function' ? root.querySelector('.df-ppt-cover') : null))
    : null;
  if (!el || !el.style) return () => {};

  const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const win = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
  if (!win || typeof el.addEventListener !== 'function') {
    el.style.setProperty('--df-cover-mx', '0.5');
    el.style.setProperty('--df-cover-my', '0.5');
    return () => {};
  }

  // 触屏粗指针 / 系统减少动态效果：保持静态封面，不挂监听
  if (mediaMatches(win, '(prefers-reduced-motion: reduce)') || mediaMatches(win, '(pointer: coarse)')) {
    el.style.setProperty('--df-cover-mx', '0.5');
    el.style.setProperty('--df-cover-my', '0.5');
    return () => {};
  }

  let rafId = 0;
  let pending = null;
  const raf = typeof win.requestAnimationFrame === 'function'
    ? (cb) => win.requestAnimationFrame(cb)
    : (cb) => win.setTimeout(cb, 16);
  const cancelRaf = typeof win.cancelAnimationFrame === 'function'
    ? (id) => win.cancelAnimationFrame(id)
    : (id) => win.clearTimeout(id);

  const apply = () => {
    rafId = 0;
    if (!pending) return;
    const x = pending.x;
    const y = pending.y;
    pending = null;
    el.style.setProperty('--df-cover-mx', x.toFixed(4));
    el.style.setProperty('--df-cover-my', y.toFixed(4));
  };

  const onMove = (ev) => {
    const rect = typeof el.getBoundingClientRect === 'function'
      ? el.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
    pending = normalizeCoverPointer(ev.clientX, ev.clientY, rect);
    if (!rafId) rafId = raf(apply);
  };

  const onLeave = () => {
    if (rafId) {
      cancelRaf(rafId);
      rafId = 0;
    }
    pending = null;
    el.style.setProperty('--df-cover-mx', '0.5');
    el.style.setProperty('--df-cover-my', '0.5');
  };

  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerleave', onLeave);
  el.addEventListener('pointercancel', onLeave);

  return () => {
    if (rafId) {
      cancelRaf(rafId);
      rafId = 0;
    }
    pending = null;
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerleave', onLeave);
    el.removeEventListener('pointercancel', onLeave);
  };
}
