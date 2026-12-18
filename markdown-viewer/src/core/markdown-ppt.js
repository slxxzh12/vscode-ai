// Web 预览与静态网站共用的 PPT 演示控制器。
// 这里统一负责：DOM 结构、翻页、键盘、全屏、等待增强完成后再显隐。
// 调用方只注入“这一页怎么渲染、怎么增强、怎么释放”三件事。

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * @param {{
 *   document?: Document,
 *   mount?: HTMLElement,
 *   filename?: string | (() => string),
 *   slideCount: () => number,
 *   slideTitle?: (index: number) => string,
 *   renderSlide: (index: number) => string | Promise<string>,
 *   enhance?: (body: HTMLElement) => Promise<any> | any,
 *   slideFx?: (body: HTMLElement) => void | (() => void),
 *   dispose?: (body: HTMLElement) => void,
 *   renderError?: (error: any) => string,
 *   labels?: { open?: string, close?: string, prev?: string, next?: string },
 *   showOpenButton?: boolean,
 *   onOpen?: () => void,
 *   onClose?: (restore: boolean) => void,
 * }} options
 */
export function createPptPresenter(options) {
  const opts = options || {};
  const doc = opts.document || document;
  const mount = opts.mount || doc.body;
  const labels = opts.labels || {};

  let open = false;
  let index = 0;
  let seq = 0;
  let fullscreen = false;
  let prevOverflow = '';
  let slideCleanup = null;
  let chromeHideTimer = 0;
  const CHROME_AUTO_HIDE_MS = 6000;

  let openButton = null;
  if (opts.showOpenButton) {
    openButton = make('button', 'df-ppt-open', labels.open || 'PPT');
    openButton.type = 'button';
    openButton.addEventListener('click', () => show(0));
    mount.appendChild(openButton);
  }

  const root = make('div', 'df-ppt');
  root.hidden = true;
  const win = make('div', 'df-ppt-window');
  const head = make('header', 'df-ppt-head');
  const fileEl = make('span', 'df-ppt-file', '');
  const titleEl = make('span', 'df-ppt-title', '');
  const closeBtn = make('button', 'df-ppt-close', '\u00d7');
  closeBtn.type = 'button';
  if (labels.close) closeBtn.title = labels.close;
  const main = make('div', 'df-ppt-main');
  const body = make('div', 'md-body df-ppt-body');
  const foot = make('footer', 'df-ppt-foot');
  const prevBtn = make('button', 'df-ppt-btn df-ppt-nav', labels.prev || '\u2190');
  prevBtn.type = 'button';
  const countEl = make('span', 'df-ppt-count', '');
  const nextBtn = make('button', 'df-ppt-btn df-ppt-nav', labels.next || '\u2192');
  nextBtn.type = 'button';
  const hideBtn = make('button', 'df-ppt-btn df-ppt-hide', labels.hide || 'Hide pager');
  hideBtn.type = 'button';
  const exportBtn = opts.onExport
    ? make('button', 'df-ppt-btn df-ppt-export', labels.export || 'Export PPT')
    : null;
  if (exportBtn) exportBtn.type = 'button';

  head.append(fileEl, titleEl);
  if (exportBtn) head.appendChild(exportBtn);
  head.appendChild(closeBtn);
  main.appendChild(body);
  foot.append(prevBtn, countEl, nextBtn, hideBtn);
  win.append(head, main, foot);
  root.appendChild(win);
  mount.appendChild(root);

  function total() {
    const n = Number(opts.slideCount && opts.slideCount());
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function filename() {
    return typeof opts.filename === 'function' ? (opts.filename() || '') : (opts.filename || '');
  }

  function release() {
    if (slideCleanup) {
      const fn = slideCleanup;
      slideCleanup = null;
      try { fn(); } catch { /* ignore */ }
    }
    if (opts.dispose) {
      try { opts.dispose(body); } catch { /* ignore */ }
    }
  }

  let navHidden = false;
  let busy = false;
  const exportLabel = labels.export || 'Export PPT';
  const exportingLabel = labels.exporting || 'Exporting {done} / {total}';

  function applyChromeHidden(hidden) {
    head.classList.toggle('is-auto-hidden', hidden);
    foot.classList.toggle('is-auto-hidden', hidden);
  }

  function applyNavHidden() {
    head.classList.toggle('is-nav-hidden', navHidden);
    foot.classList.toggle('is-nav-hidden', navHidden);
    if (navHidden) {
      cancelChromeHide();
      applyChromeHidden(false);
    }
    hideBtn.textContent = labels.hide || 'Hide pager';
    hideBtn.title = hideBtn.textContent;
    hideBtn.setAttribute('aria-pressed', navHidden ? 'true' : 'false');
  }

  function cancelChromeHide() {
    if (chromeHideTimer) {
      clearTimeout(chromeHideTimer);
      chromeHideTimer = 0;
    }
  }

  function hovered(el) {
    try {
      return typeof el.matches === 'function' && el.matches(':hover');
    } catch {
      return false;
    }
  }

  function scheduleChromeHide() {
    cancelChromeHide();
    chromeHideTimer = setTimeout(() => {
      chromeHideTimer = 0;
      if (!open || navHidden || busy) return;
      if (hovered(head) || hovered(foot)) return;
      applyChromeHidden(true);
    }, CHROME_AUTO_HIDE_MS);
  }

  function revealChrome() {
    if (navHidden) return;
    cancelChromeHide();
    applyChromeHidden(false);
    if (!busy) scheduleChromeHide();
  }

  function onPointerMove() {
    if (!open || navHidden) return;
    revealChrome();
  }

  function onChromeEnter() {
    if (!open || navHidden) return;
    cancelChromeHide();
    applyChromeHidden(false);
  }

  function onChromeLeave() {
    if (!open || navHidden) return;
    scheduleChromeHide();
  }

  applyNavHidden();

  function setChrome(size) {
    fileEl.textContent = filename();
    titleEl.textContent = (opts.slideTitle && opts.slideTitle(index)) || '';
    countEl.textContent = size ? `${index + 1} / ${size}` : `0 / ${size}`;
    prevBtn.disabled = index <= 0;
    nextBtn.disabled = index >= size - 1;
    if (exportBtn) exportBtn.disabled = busy || !size;
  }

  // 封面页 / 内容页给正文容器与根节点加类，交给 CSS 切换铺满封面或内容版式。
  function applySlideKind() {
    const kind = typeof opts.slideKind === 'function' ? opts.slideKind(index) : 'content';
    const isCover = kind === 'cover';
    body.classList.toggle('df-ppt-body--cover', isCover);
    body.classList.toggle('df-ppt-body--content', !isCover);
    root.classList.toggle('is-cover', isCover);
    root.classList.toggle('is-content', !isCover);
  }

  function clearSlideKind() {
    body.classList.remove('df-ppt-body--cover');
    body.classList.remove('df-ppt-body--content');
    root.classList.remove('is-cover');
    root.classList.remove('is-content');
  }

  async function render() {
    if (!open) return;
    const size = total();
    if (index >= size) index = Math.max(0, size - 1);
    if (index < 0) index = 0;
    const my = ++seq;
    setChrome(size);
    if (!size) {
      release();
      body.innerHTML = '';
      delete body.dataset.dfPending;
      clearSlideKind();
      return;
    }
    applySlideKind();
    release();
    let html = '';
    try {
      html = await opts.renderSlide(index);
    } catch (e) {
      if (my === seq && open) {
        body.innerHTML = opts.renderError ? opts.renderError(e) : '';
        delete body.dataset.dfPending;
      }
      return;
    }
    if (my !== seq || !open) return;
    body.innerHTML = html || '';
    // 每页从顶部开始，避免沿用上一页的滚动位置导致截图看起来一样
    main.scrollTop = 0;
    main.scrollLeft = 0;
    // 有 Mermaid/图表时先隐藏整页，增强完成再显示，避免原始代码 / 尺寸跳变
    if (body.querySelector('pre.mermaid')) body.dataset.dfPending = '1';
    else delete body.dataset.dfPending;
    try {
      if (opts.enhance) await opts.enhance(body);
    } catch (e) {
      if (my !== seq || !open) return;
      body.innerHTML = opts.renderError ? opts.renderError(e) : '';
    }
    if (my !== seq || !open) return;
    delete body.dataset.dfPending;
    if (opts.slideFx) {
      try {
        const cleanup = opts.slideFx(body);
        slideCleanup = typeof cleanup === 'function' ? cleanup : null;
      } catch {
        slideCleanup = null;
      }
    }
    body.dataset.slideIndex = String(index);
  }

  async function requestFullscreen() {
    if (doc.fullscreenElement) {
      fullscreen = true;
      return;
    }
    const el = root;
    const req = el.requestFullscreen
      || el.webkitRequestFullscreen
      || el.msRequestFullscreen;
    if (typeof req !== 'function') return;
    try {
      const result = req.call(el);
      if (result && typeof result.then === 'function') await result;
      fullscreen = true;
    } catch {
      // 浏览器 / 用户拒绝时保持铺满视口
    }
  }

  function exitFullscreen() {
    fullscreen = false;
    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      try {
        const p = doc.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* ignore */ }
    }
  }

  function onFullscreenChange() {
    if (!fullscreen) return;
    if (!doc.fullscreenElement) {
      fullscreen = false;
      hide();
    }
  }

  function onKey(e) {
    if (!open) return;
    if (busy) return;
    const target = e.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case 'Escape': e.preventDefault(); hide(); break;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp': e.preventDefault(); prev(); break;
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown': e.preventDefault(); next(); break;
      case ' ':
      case 'Spacebar': e.preventDefault(); if (e.shiftKey) prev(); else next(); break;
      case 'Home': e.preventDefault(); go(0); break;
      case 'End': e.preventDefault(); go(total() - 1); break;
      default: break;
    }
  }

  function go(i) {
    if (!open || busy) return;
    const size = total();
    const nextIndex = Math.min(Math.max(0, Number(i) || 0), Math.max(0, size - 1));
    if (nextIndex === index) return;
    index = nextIndex;
    revealChrome();
    void render();
  }

  function show(startIndex) {
    const size = total();
    if (!size) return;
    open = true;
    index = Math.min(Math.max(0, Number(startIndex) || 0), size - 1);
    prevOverflow = doc.documentElement.style.overflow;
    doc.documentElement.style.overflow = 'hidden';
    root.hidden = false;
    navHidden = false;
    applyNavHidden();
    revealChrome();
    if (exportBtn) { exportBtn.textContent = exportLabel; exportBtn.disabled = false; }
    if (opts.onOpen) opts.onOpen();
    void requestFullscreen();
    void render();
  }

  function hide(restore) {
    if (!open) return;
    open = false;
    seq++;
    cancelChromeHide();
    exitFullscreen();
    release();
    body.innerHTML = '';
    delete body.dataset.dfPending;
    clearSlideKind();
    root.hidden = true;
    doc.documentElement.style.overflow = prevOverflow;
    if (opts.onClose) opts.onClose(restore !== false);
  }

  function next() {
    if (!open || busy) return;
    if (index < total() - 1) { index++; revealChrome(); void render(); }
  }

  function prev() {
    if (!open || busy) return;
    if (index > 0) { index--; revealChrome(); void render(); }
  }

  function size() { return total(); }

  function indexNow() { return index; }

  function captureEl() { return main; }

  function isBusy() { return busy; }

  async function renderAt(i) {
    const n = total();
    if (!n) return;
    const target = Math.min(Math.max(0, Number(i) || 0), n - 1);
    // 导出期间如果有别的 render 抢先执行，本次 render 会被 seq 守卫丢弃。
    // 这里确认当前页真的落到 DOM 上，否则重试，避免截图全是同一页。
    for (let attempt = 0; attempt < 3; attempt++) {
      index = target;
      await render();
      if (body.dataset.slideIndex === String(target)) break;
    }
    // 等一帧排版完成，导出截图时拿到的是当前页而不是上一页
    await new Promise((resolve) => {
      const raf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (cb) => setTimeout(cb, 0);
      raf(() => raf(resolve));
    });
  }

  async function runExport() {
    if (busy || !exportBtn || !opts.onExport) return;
    busy = true;
    cancelChromeHide();
    applyChromeHidden(false);
    if (open) setChrome(total());
    exportBtn.disabled = true;
    exportBtn.textContent = exportingLabel.replace('{done}', '0').replace('{total}', String(total()));
    const progress = (done, totalCount) => {
      const d = Number(done) || 0;
      const t = Number(totalCount) || total();
      exportBtn.textContent = exportingLabel.replace('{done}', String(d)).replace('{total}', String(t));
    };
    root.classList.add('is-exporting');
    try {
      await opts.onExport(progress);
    } catch (e) {
      if (opts.onExportError) {
        try { opts.onExportError(e); } catch { /* ignore handler errors */ }
      }
    } finally {
      root.classList.remove('is-exporting');
      busy = false;
      exportBtn.textContent = exportLabel;
      if (open) {
        setChrome(total());
        revealChrome();
      } else {
        exportBtn.disabled = true;
      }
    }
  }

  if (exportBtn) exportBtn.addEventListener('click', () => { void runExport(); });

  function refresh() {
    if (!open || busy) return;
    void render();
  }

  function destroy() {
    cancelChromeHide();
    hide(false);
    doc.removeEventListener('keydown', onKey);
    doc.removeEventListener('fullscreenchange', onFullscreenChange);
    root.removeEventListener('pointermove', onPointerMove);
    head.removeEventListener('pointerenter', onChromeEnter);
    head.removeEventListener('pointerleave', onChromeLeave);
    foot.removeEventListener('pointerenter', onChromeEnter);
    foot.removeEventListener('pointerleave', onChromeLeave);
    root.remove();
    if (openButton) openButton.remove();
  }

  closeBtn.addEventListener('click', () => hide());
  prevBtn.addEventListener('click', prev);
  nextBtn.addEventListener('click', next);
  hideBtn.addEventListener('click', () => { navHidden = true; applyNavHidden(); });
  root.addEventListener('click', (e) => { if (e.target === root) hide(); });
  root.addEventListener('pointermove', onPointerMove);
  head.addEventListener('pointerenter', onChromeEnter);
  head.addEventListener('pointerleave', onChromeLeave);
  foot.addEventListener('pointerenter', onChromeEnter);
  foot.addEventListener('pointerleave', onChromeLeave);
  doc.addEventListener('keydown', onKey);
  doc.addEventListener('fullscreenchange', onFullscreenChange);

  return {
    element: root,
    isOpen: () => open,
    open: show,
    close: hide,
    toggle: (startIndex) => (open ? hide() : show(startIndex || 0)),
    next,
    prev,
    refresh,
    size,
    index: indexNow,
    renderAt,
    captureEl,
    isBusy,
    destroy,
  };
}
