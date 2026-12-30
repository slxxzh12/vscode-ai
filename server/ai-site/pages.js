import { t } from '../i18n.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;font:14px/1.6 ui-sans-serif,system-ui,"Segoe UI","Microsoft YaHei",sans-serif;background:#e8ecf1;color:#26303c}
header{display:flex;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid #ccd4de;background:#dfe5ec}
header h1{font-size:16px;margin:0;flex:1}
a{color:#2563eb;text-decoration:none}
main{padding:18px;max-width:1000px;margin:0 auto}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.card{display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid #ccd4de;border-radius:10px;background:#f2f5f8;color:#26303c}
.card:hover{border-color:#2563eb}
.cardform{margin:0}
.cardform .card{width:100%;font:inherit;text-align:left;cursor:pointer}
.logo{width:42px;height:42px;border-radius:8px;object-fit:cover;background:#dde4ec;flex:none;display:flex;align-items:center;justify-content:center;font-size:20px}
.card b{display:block;color:#111827}
.card small{color:#5b6776}
form.card{display:block}
label{display:block;margin:10px 0 4px;color:#4b5866}
input,select,textarea{width:100%;padding:7px 9px;border-radius:6px;border:1px solid #bfc9d6;background:#f7f9fb;color:#1f2937;font:inherit}
input:focus,select:focus,textarea:focus{outline:2px solid #93c5fd;outline-offset:1px}
textarea{min-height:90px;resize:vertical}
button{padding:7px 16px;border-radius:6px;border:1px solid #2563eb;background:#2563eb;color:#fff;cursor:pointer;font:inherit}
button:disabled{opacity:.5;cursor:default}
pre{background:#e9edf2;border:1px solid #ccd4de;border-radius:8px;padding:10px;white-space:pre-wrap;overflow:auto;max-height:360px;font-size:12px;color:#1f2937}
.out{list-style:none;padding:0;margin:0}
.out li{display:flex;gap:10px;align-items:center;padding:6px 0;border-bottom:1px solid #dbe1e8}
.out li span{flex:1;word-break:break-all}
.err{color:#dc2626}
.muted{color:#5b6776}
.runwrap{display:flex;flex-direction:column;height:calc(100vh - 50px);max-width:none;margin:0;padding:12px 16px;box-sizing:border-box;gap:10px}
.runbar{display:flex;align-items:center;gap:8px;font-size:13px;color:#4b5866;flex:none}
.rundot{width:9px;height:9px;border-radius:50%;background:#94a3b8;flex:none}
.rundot.running{background:#eab308;animation:runpulse 1s ease-in-out infinite}
.rundot.success{background:#22c55e}
.rundot.error,.rundot.timeout{background:#ef4444}
@keyframes runpulse{0%,100%{opacity:1}50%{opacity:.35}}
.term{flex:1;min-height:0;margin:0;padding:14px 16px;overflow:auto;white-space:pre-wrap;word-break:break-word;background:#1b2430;color:#cfd9e6;border:1px solid #2b3644;border-radius:10px;font:12.5px/1.55 ui-monospace,Consolas,"Cascadia Mono","Courier New",monospace}
.modal{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:24px;z-index:50}
.modal[hidden]{display:none}
.modalbox{width:min(1100px,94vw);height:min(88vh,900px);overflow:auto;background:#f7f9fb;border:1px solid #b9c4d2;border-radius:12px;box-shadow:0 18px 50px rgba(15,23,42,.28);padding:16px 20px;box-sizing:border-box}
.modalhead{display:flex;align-items:center;gap:10px;margin-bottom:8px}
.modalhead b{flex:1;font-size:16px;color:#111827}
.modalhead a{font-size:20px;line-height:1;color:#5b6776;padding:0 4px}
.restable{width:100%;border-collapse:collapse;margin-top:10px;background:#fff;font-size:13px}
.restable th,.restable td{border:1px solid #d5dce6;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}
.restable th{background:#e9eef4;color:#334155;font-weight:600}
.tablewrap{overflow:auto;max-height:420px;border-radius:8px}
.summary{display:flex;flex-wrap:wrap;gap:14px;margin:10px 0 4px;color:#4b5866;font-size:13px}
.summary b{color:#111827}
.pipebar{display:flex;flex-direction:column;gap:4px;margin:0 0 14px;padding:10px 12px;border:1px solid #ccd4de;border-radius:10px;background:#dfe5ec}
.pipeitem{display:flex;gap:10px;font-size:13px;color:#4b5866;align-items:flex-start}
.pipeitem span{flex:none;min-width:84px;color:#5b6776}
.pipeval{color:#111827;font-weight:600;word-break:break-all}
`;

function shell(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

const CODE_WRITER_PLUGIN = 'code-writer';

export function isCodeWriterPlugin(plugin) {
  return !!plugin && String(plugin.name || '') === CODE_WRITER_PLUGIN;
}

function pipelineInfoHtml(pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return '';
  const items = [
    [t('ai_site.pipeline.name'), pipeline.name || pipeline.id || ''],
    [t('ai_site.pipeline.docs_dir'), pipeline.docsDir || ''],
    [t('ai_site.pipeline.solution_dir'), pipeline.solutionDir || ''],
    [t('ai_site.pipeline.code_dir'), pipeline.codeDir || ''],
    [t('ai_site.pipeline.verify_dir'), pipeline.verifyDir || ''],
  ].filter(([, value], i) => (i === 0 ? !!value : true));
  if (!items.length) return '';
  return `<section class="pipebar">${items.map(([label, value]) => `<div class="pipeitem"><span>${esc(label)}</span><b class="pipeval">${esc(value || '-')}</b></div>`).join('')}</section>`;
}

export function loginPage({ base = '', error = false }) {
  const action = `${base}/__login`;
  return shell(t('ai_site.login.title'),
    `<header><h1>${esc(t('ai_site.login.title'))}</h1></header>
<main><form class="card" method="POST" action="${esc(action)}">
<label>${esc(t('ai_site.login.token'))}</label><input name="token" type="password" autocomplete="off" />
${error ? `<p class="err">${esc(t('ai_site.login.error'))}</p>` : ''}
<p><button type="submit">${esc(t('ai_site.login.submit'))}</button></p>
</form></main>`);
}

export function listPage({ base = '', plugins = [], authenticated = false, pipeline = null }) {
  const cards = plugins.map((p) => {
    const inner = `<span class="logo">${p.hasLogo ? `<img class="logo" src="${esc(`${base}/__assets/logo/${encodeURIComponent(p.name)}`)}" alt="" />` : '🧩'}</span>
<span><b>${esc(p.title)}</b><small>${esc(p.description || '')}${p.error ? ` · ${esc(t('ai_site.plugins.bad'))}` : ''}</small></span>`;
    return `<a class="card" data-plugin="${esc(p.name)}" data-bad="${p.error ? '1' : ''}" href="${esc(`${base}/p/${encodeURIComponent(p.name)}`)}">${inner}</a>`;
  }).join('');
  const L = {
    running: t('ai_site.form.running'),
    done: t('ai_site.run.status.success'),
    err: t('ai_site.jsrun.failed'),
    empty: t('ai_site.result.empty'),
    file: t('ai_site.jsrun.file'),
    apiTitle: t('ai_site.api.title'),
    apiMethod: t('ai_site.api.method'),
    apiEndpoint: t('ai_site.api.endpoint'),
    apiAuthHint: t('ai_site.api.auth_hint'),
    apiBodyHint: t('ai_site.api.body_hint'),
    apiCurlHint: t('ai_site.api.curl_hint'),
    ptitle: t('ai_site.pipeline.name'),
    pdocs: t('ai_site.pipeline.docs_dir'),
    psol: t('ai_site.pipeline.solution_dir'),
    pcode: t('ai_site.pipeline.code_dir'),
    pverify: t('ai_site.pipeline.verify_dir'),
    codeWriter: CODE_WRITER_PLUGIN,
  };
  const script = `
(function(){
  const base = ${JSON.stringify(base)};
  const L = ${JSON.stringify(L)};
  const modal = document.getElementById('modal');
  const mtitle = document.getElementById('mtitle');
  const mbody = document.getElementById('mbody');
  const ESC = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return ESC[c]; }); }
  function fileToBase64(file){ return new Promise(function(resolve, reject){ var r = new FileReader(); r.onload = function(){ var s = String(r.result || ''); resolve(s.indexOf(',') >= 0 ? s.slice(s.indexOf(',') + 1) : s); }; r.onerror = function(){ reject(r.error || new Error('read failed')); }; r.readAsDataURL(file); }); }
  function closeModal(){ modal.hidden = true; mbody.innerHTML = ''; }
  function pipelineHtml(p, plugin){
    if (!p) return '';
    if (!plugin || String(plugin.name || '') !== L.codeWriter) return '';
    const rows = [[L.ptitle, p.name || p.id || ''], [L.pdocs, p.docsDir || ''], [L.psol, p.solutionDir || ''], [L.pcode, p.codeDir || ''], [L.pverify, p.verifyDir || '']].filter(function(x, i){ return i === 0 ? !!x[1] : true; });
    if (!rows.length) return '';
    return '<section class="pipebar">' + rows.map(function(r){ return '<div class="pipeitem"><span>' + esc(r[0]) + '</span><b class="pipeval">' + esc(r[1] || '-') + '</b></div>'; }).join('') + '</section>';
  }
  document.getElementById('mclose').addEventListener('click', function(e){ e.preventDefault(); closeModal(); });
  modal.addEventListener('click', function(e){ if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !modal.hidden) closeModal(); });
  function fieldHtml(f){
    const req = f.required ? ' required' : '';
    const id = 'fld_' + f.key;
    if (f.type === 'checkbox') {
      return '<label><input id="' + id + '" type="checkbox" name="' + esc(f.key) + '" value="1"' + (f.default === 'true' ? ' checked' : '') + ' /> ' + esc(f.label) + '</label>';
    }
    if (f.type === 'file') {
      const acc = f.accept ? ' accept="' + esc(f.accept) + '"' : '';
      return '<label for="' + id + '">' + esc(f.label) + (f.required ? ' *' : '') + '</label><input type="file" id="' + id + '" name="' + esc(f.key) + '"' + req + acc + ' />';
    }
    let input = '';
    if (f.type === 'textarea') input = '<textarea id="' + id + '" name="' + esc(f.key) + '"' + req + ' placeholder="' + esc(f.placeholder || '') + '">' + esc(f.default || '') + '</textarea>';
    else if (f.type === 'select') {
      const opts = (f.options || []).map(function(o){ return '<option value="' + esc(o) + '"' + (String(f.default) === String(o) ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('');
      input = '<select id="' + id + '" name="' + esc(f.key) + '"' + req + '>' + opts + '</select>';
    } else {
      const attrs = ['type="' + esc(f.type || 'text') + '"', 'id="' + id + '"', 'name="' + esc(f.key) + '"'];
      if (f.required) attrs.push('required');
      if (f.placeholder !== undefined) attrs.push('placeholder="' + esc(f.placeholder) + '"');
      if (f.default !== undefined) attrs.push('value="' + esc(f.default) + '"');
      if (f.min !== undefined) attrs.push('min="' + esc(f.min) + '"');
      if (f.max !== undefined) attrs.push('max="' + esc(f.max) + '"');
      if (f.step !== undefined) attrs.push('step="' + esc(f.step) + '"');
      input = '<input ' + attrs.join(' ') + ' />';
    }
    return '<label for="' + id + '">' + esc(f.label) + (f.required ? ' *' : '') + '</label>' + input;
  }
  function getByPath(obj, pathStr){
    if (!pathStr) return undefined;
    const parts = String(pathStr).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length; i++){ if (cur == null) return undefined; cur = cur[parts[i]]; }
    return cur;
  }
  function detectRows(json){
    if (Array.isArray(json)) return json;
    if (json && typeof json === 'object'){
      const keys = ['items','list','rows','data','records','results'];
      for (let i = 0; i < keys.length; i++) if (Array.isArray(json[keys[i]])) return json[keys[i]];
      const ks = Object.keys(json);
      for (let i = 0; i < ks.length; i++) if (Array.isArray(json[ks[i]])) return json[ks[i]];
    }
    return null;
  }
  function renderTable(columns, rows){
    const cols = (columns && columns.length) ? columns : (rows[0] && typeof rows[0] === 'object' ? Object.keys(rows[0]).map(function(k){ return { key:k, label:k }; }) : []);
    let h = '<div class="tablewrap"><table class="restable"><thead><tr>' + cols.map(function(c){ return '<th>' + esc(c.label || c.key) + '</th>'; }).join('') + '</tr></thead><tbody>';
    h += rows.map(function(r){ return '<tr>' + cols.map(function(c){ let v = r && typeof r === 'object' ? getByPath(r, c.key) : ''; if (v && typeof v === 'object') { try { v = JSON.stringify(v); } catch(e){ v = String(v); } } return '<td>' + esc(v == null ? '' : v) + '</td>'; }).join('') + '</tr>'; }).join('');
    h += '</tbody></table></div>';
    return h;
  }
  function renderResult(plugin, payload){
    const out = payload && payload.result ? payload.result : null;
    if (!out) return '<p class="muted">' + esc(L.empty) + '</p>';
    const ui = (plugin && plugin.ui && plugin.ui.result) || {};
    const type = ui.type && ui.type !== 'auto' ? ui.type : '';
    if (type === 'csv' || (!type && out.kind === 'csv')) return '<pre>' + esc(out.csv || '') + '</pre>';
    if (type === 'markdown' || (!type && out.kind === 'markdown')) return '<pre>' + esc(out.markdown || '') + '</pre>';
    if (type === 'file' || out.kind === 'file') {
      return '<p>' + esc(L.file) + ': <a href="' + esc(payload.fileUrl || '') + '">' + esc(out.file || '') + '</a></p>';
    }
    const json = out.kind === 'json' ? out.json : out;
    if (type === 'table' || (!type && detectRows(json))) {
      const rows = ui.rows ? getByPath(json, ui.rows) : detectRows(json);
      if (Array.isArray(rows)) {
        let h = '';
        if (Array.isArray(ui.summary)) {
          const parts = ui.summary.map(function(x){ const v = json && typeof json === 'object' ? getByPath(json, x.key) : ''; return '<span class="sumitem">' + esc(x.label || x.key) + ': <b>' + esc(v == null ? '' : v) + '</b></span>'; });
          if (parts.length) h += '<div class="summary">' + parts.join('') + '</div>';
        }
        return h + renderTable(ui.columns, rows);
      }
    }
    let text = '';
    try { text = JSON.stringify(json, null, 2); } catch(e) { text = String(json); }
    return '<pre>' + esc(text) + '</pre>';
  }
  function pollRun(runId, statusEl, pre, btn){
    const statusMap = ${JSON.stringify({
      running: t('ai_site.run.status.running'),
      success: t('ai_site.run.status.success'),
      error: t('ai_site.run.status.error'),
      timeout: t('ai_site.run.status.timeout'),
    })};
    const ANSI = new RegExp(String.fromCharCode(27) + '\\\\[[0-9;?]*[ -/]*[@-~]', 'g');
    function clean(s){ return String(s || '').replace(ANSI, '').replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n'); }
    async function tick(){
      try {
        const r = await fetch(base + '/__api/runs/' + encodeURIComponent(runId));
        if (r.ok) {
          const m = await r.json();
          const text = clean(m.log || '');
          if (pre.textContent !== text) { pre.textContent = text; pre.scrollTop = pre.scrollHeight; }
          statusEl.textContent = statusMap[m.status] || m.status || '';
          if (m.status !== 'running') { btn.disabled = false; return; }
        }
      } catch(e) {}
      setTimeout(tick, 700);
    }
    tick();
  }
  async function openPlugin(name){
    let plugin;
    let curPipeline = null;
    try {
      const r = await fetch(base + '/__api/plugin/' + encodeURIComponent(name));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      plugin = data.plugin;
      if (data.pipeline !== undefined) curPipeline = data.pipeline;
    } catch(e){ return; }
    mtitle.textContent = plugin.title || plugin.name;
    let html = '<p class="muted">' + esc(plugin.description || '') + '</p>' + pipelineHtml(curPipeline, plugin);
    if (plugin.type === 'js') {
      const endpoint = base + '/p/' + encodeURIComponent(plugin.name) + '/api';
      const q = String.fromCharCode(34);
      const curl = 'curl -X POST ' + q + endpoint + q + ' -H ' + q + 'Content-Type: application/json' + q + ' -H ' + q + 'Authorization: Bearer <token>' + q + ' -d ' + q + '{' + q + 'key' + q + ':' + q + 'value' + q + '}' + q;
      html += '<p><b>' + esc(L.apiMethod) + ':</b> POST</p>' +
        '<p><b>' + esc(L.apiEndpoint) + ':</b> <code>' + esc(endpoint) + '</code></p>' +
        '<p class="muted">' + esc(L.apiAuthHint) + '</p>' +
        '<p class="muted">' + esc(L.apiBodyHint) + '</p>' +
        '<p class="muted">' + esc(L.apiCurlHint) + '</p>' +
        '<pre>' + esc(curl) + '</pre>';
      mbody.innerHTML = html;
      modal.hidden = false;
      return;
    }
    const fields = (plugin.fields || []).map(fieldHtml).join('');
    const submitText = (plugin.ui && plugin.ui.submitText) || ${JSON.stringify(t('ai_site.form.run'))};
    html += '<form id="pform" class="card">' + fields +
      '<p><button type="submit">' + esc(submitText) + '</button> <span id="pstatus" class="muted"></span></p>' +
      '</form><div id="presult"></div>';
    mbody.innerHTML = html;
    modal.hidden = false;
    const form = document.getElementById('pform');
    const btn = form.querySelector('button[type=submit]');
    const statusEl = document.getElementById('pstatus');
    const resultEl = document.getElementById('presult');
    form.addEventListener('submit', async function(ev){
      ev.preventDefault();
      const values = {};
      const files = {};
      const els = form.elements;
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (!el.name) continue;
        if (el.type === 'file') {
          const file = el.files && el.files[0];
          if (file) files[el.name] = { name: file.name, data: await fileToBase64(file) };
          continue;
        }
        if (el.type === 'checkbox') { if (el.checked) values[el.name] = '1'; }
        else values[el.name] = el.value;
      }
      btn.disabled = true; statusEl.textContent = L.running; resultEl.innerHTML = '';
      try {
        if (plugin.type === 'workflow') {
          const res = await fetch(base + '/__api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plugin: plugin.name, values: values, files: files }) });
          const j = await res.json();
          if (!res.ok || !j.runId) throw new Error(j.error || ('HTTP ' + res.status));
          const pre = document.createElement('pre');
          pre.className = 'term';
          pre.style.minHeight = '260px';
          resultEl.appendChild(pre);
          pollRun(j.runId, statusEl, pre, btn);
        } else {
          const res = await fetch(base + '/__api/exec', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plugin: plugin.name, values: values, files: files }) });
          const j = await res.json();
          if (!res.ok) throw new Error(j.message || j.error || ('HTTP ' + res.status));
          statusEl.textContent = L.done;
          resultEl.innerHTML = renderResult(plugin, j);
          btn.disabled = false;
        }
      } catch(e) {
        statusEl.textContent = L.err + ': ' + String(e && e.message || e);
        btn.disabled = false;
      }
    });
  }
  const cards = document.querySelectorAll('a.card[data-plugin]');
  for (let i = 0; i < cards.length; i++) {
    cards[i].addEventListener('click', function(e){
      if (cards[i].getAttribute('data-bad') === '1') return;
      e.preventDefault();
      openPlugin(cards[i].getAttribute('data-plugin'));
    });
  }
})();
`;
  return shell(t('ai_site.title'),
    `<header><h1>${esc(t('ai_site.title'))}</h1>${authenticated ? `<a href="${esc(`${base}/__logout`)}">${esc(t('ai_site.logout'))}</a>` : ''}</header>
<main>${plugins.length ? `<div class="grid">${cards}</div>` : `<p class="muted">${esc(t('ai_site.plugins.empty'))}</p>`}</main>
<div id="modal" class="modal" hidden><div class="modalbox"><div class="modalhead"><b id="mtitle"></b><a id="mclose" href="#">×</a></div><div id="mbody"></div></div></div>
<script>${script}</script>`);
}

function fieldHtml(f) {
  const label = `<label>${esc(f.label)}${f.required ? ' *' : ''}</label>`;
  if (f.type === 'file') {
    const acc = f.accept ? ` accept="${esc(f.accept)}"` : '';
    return `${label}<input type="file" name="${esc(f.key)}"${f.required ? ' required' : ''}${acc} />`;
  }
  if (f.type === 'textarea') {
    return `${label}<textarea name="${esc(f.key)}"${f.required ? ' required' : ''} placeholder="${esc(f.placeholder || '')}">${esc(f.default || '')}</textarea>`;
  }
  if (f.type === 'select') {
    const opts = (f.options || []).map((o) => `<option value="${esc(o)}"${String(f.default) === String(o) ? ' selected' : ''}>${esc(o)}</option>`).join('');
    return `${label}<select name="${esc(f.key)}"${f.required ? ' required' : ''}>${opts}</select>`;
  }
  if (f.type === 'checkbox') {
    return `<label><input type="checkbox" name="${esc(f.key)}" value="1"${f.default === 'true' ? ' checked' : ''} /> ${esc(f.label)}</label>`;
  }
  const attrs = [
    `type="${esc(f.type)}"`, `name="${esc(f.key)}"`,
    f.required ? 'required' : '',
    f.placeholder !== undefined ? `placeholder="${esc(f.placeholder)}"` : '',
    f.default !== undefined ? `value="${esc(f.default)}"` : '',
    f.min !== undefined ? `min="${esc(f.min)}"` : '',
    f.max !== undefined ? `max="${esc(f.max)}"` : '',
    f.step !== undefined ? `step="${esc(f.step)}"` : '',
  ].filter(Boolean).join(' ');
  return `${label}<input ${attrs} />`;
}

export function formPage({ base = '', plugin, pipeline = null }) {
  const fields = (plugin.fields || []).map(fieldHtml).join('');
  const script = `
const base = ${JSON.stringify(base)};
const form = document.getElementById('f');
const statusEl = document.getElementById('status');
const RUNNING = ${JSON.stringify(t('ai_site.form.running'))};
const btn = form.querySelector('button[type=submit]');
function fileToBase64(file){ return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => { const s = String(r.result || ''); resolve(s.indexOf(',') >= 0 ? s.slice(s.indexOf(',') + 1) : s); }; r.onerror = () => reject(r.error || new Error('read failed')); r.readAsDataURL(file); }); }
form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const values = {};
  const files = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'file') {
      const file = el.files && el.files[0];
      if (file) files[el.name] = { name: file.name, data: await fileToBase64(file) };
      continue;
    }
    if (el.type === 'checkbox') { if (el.checked) values[el.name] = '1'; }
    else values[el.name] = el.value;
  }
  btn.disabled = true; statusEl.textContent = RUNNING;
  try {
    const res = await fetch(base + '/__api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plugin: ${JSON.stringify(plugin.name)}, values, files }) });
    const j = await res.json();
    if (!res.ok || !j.runId) throw new Error(j.error || ('HTTP ' + res.status));
    // 同页签内跳转，不新开窗口
    location.href = new URL(base + '/__run/' + encodeURIComponent(j.runId), location.href).href;
  } catch (e) {
    statusEl.textContent = String(e && e.message || e);
    btn.disabled = false;
  }
});
`;
  return shell(`${plugin.title} · ${t('ai_site.title')}`,
    `<header><h1>${esc(plugin.title)}</h1><a href="${esc(base || '/')}">${esc(t('ai_site.title'))}</a></header>
<main>
<p class="muted">${esc(plugin.description || '')}</p>
${isCodeWriterPlugin(plugin) ? pipelineInfoHtml(pipeline) : ''}
<form id="f" class="card">${fields}
<p><button type="submit">${esc(t('ai_site.form.run'))}</button> <span id="status" class="muted"></span></p>
</form>
<p class="muted">${esc(t('ai_site.run.new_tab_hint'))}</p>
</main><script>${script}</script>`);
}

export function apiDocPage({ base = '', plugin }) {
  const endpoint = `${base}/p/${encodeURIComponent(plugin.name)}/api`;
  const curl = `curl -X POST "${endpoint}" -H "Content-Type: application/json" -H "Authorization: Bearer <token>" -d "{\\"key\\":\\"value\\"}"`;
  return shell(`${plugin.title} · ${t('ai_site.api.title')}`,
    `<header><h1>${esc(plugin.title)} · ${esc(t('ai_site.api.title'))}</h1><a href="${esc(base || '/')}">${esc(t('ai_site.title'))}</a></header>
<main>
<p class="muted">${esc(plugin.description || '')}</p>
<p><b>${esc(t('ai_site.api.method'))}:</b> POST</p>
<p><b>${esc(t('ai_site.api.endpoint'))}:</b> <code>${esc(endpoint)}</code></p>
<p class="muted">${esc(t('ai_site.api.auth_hint'))}</p>
<p class="muted">${esc(t('ai_site.api.body_hint'))}</p>
<p class="muted">${esc(t('ai_site.api.curl_hint'))}</p>
<pre>${esc(curl)}</pre>
</main>`);
}

export function jsFormPage({ base = '', plugin }) {
  const fields = (plugin.fields || []).map(fieldHtml).join('');
  const action = `${base}/p/${encodeURIComponent(plugin.name)}/run`;
  return shell(`${plugin.title} · ${t('ai_site.title')}`,
    `<header><h1>${esc(plugin.title)}</h1><a href="${esc(base || '/')}">${esc(t('ai_site.title'))}</a></header>
<main>
<p class="muted">${esc(plugin.description || '')}</p>
<form method="POST" action="${esc(action)}">${fields}
<p><button type="submit">${esc(t('ai_site.action.run'))}</button></p>
</form>
</main>`);
}

export function actionPage({ base = '', plugin }) {
  const action = `${base}/p/${encodeURIComponent(plugin.name)}/run`;
  return shell(`${plugin.title} · ${t('ai_site.title')}`,
    `<header><h1>${esc(plugin.title)}</h1><a href="${esc(base || '/')}">${esc(t('ai_site.title'))}</a></header>
<main>
<p class="muted">${esc(plugin.description || '')}</p>
<p class="muted">${esc(t('ai_site.action.hint'))}</p>
<form method="POST" action="${esc(action)}"><button type="submit">${esc(t('ai_site.action.run'))}</button></form>
</main>`);
}

export function jsResultPage({ base = '', record = {} }) {
  const result = record.result || {};
  let body = '';
  if (record.error) {
    body = `<p class="err">${esc(t('ai_site.jsrun.failed'))}: ${esc(record.error)}</p>`;
  } else if (result.kind === 'csv') {
    body = `<pre>${esc(result.csv || '')}</pre>`;
  } else if (result.kind === 'markdown') {
    body = `<pre>${esc(result.markdown || '')}</pre>`;
  } else if (result.kind === 'file') {
    const href = `${base}/__jsrun/${encodeURIComponent(record.id)}/file`;
    body = `<p>${esc(t('ai_site.jsrun.file'))}: <a href="${esc(href)}">${esc(result.file || '')}</a></p>
<p><a href="${esc(href)}">${esc(t('ai_site.jsrun.download'))}</a></p>`;
  } else {
    const text = (() => { try { return JSON.stringify(result.json ?? null, null, 2); } catch { return String(result.json); } })();
    body = `<pre>${esc(text)}</pre>`;
  }
  const rerun = record.plugin && record.status !== undefined
    ? `<p><form method="POST" action="${esc(`${base}/p/${encodeURIComponent(record.plugin)}/run`)}"><button type="submit">${esc(t('ai_site.jsrun.rerun'))}</button></form></p>`
    : '';
  return shell(`${record.pluginTitle || record.plugin || ''} · ${t('ai_site.jsrun.title')}`,
    `<header><h1>${esc(`${record.pluginTitle || record.plugin || ''} · ${t('ai_site.jsrun.title')}`)}</h1><a href="${esc(base || '/')}">${esc(t('ai_site.jsrun.back'))}</a></header>
<main>${body}${rerun}</main>`);
}

export function runPage({ base = '', runId = '' }) {
  const LABELS = {
    running: t('ai_site.run.status.running'),
    success: t('ai_site.run.status.success'),
    error: t('ai_site.run.status.error'),
    timeout: t('ai_site.run.status.timeout'),
  };
  const script = `
const base = ${JSON.stringify(base)};
const id = ${JSON.stringify(String(runId))};
const LABELS = ${JSON.stringify(LABELS)};
const term = document.getElementById('term');
const statusEl = document.getElementById('rstatus');
const dot = document.getElementById('dot');
const pluginEl = document.getElementById('rplugin');
const ANSI = new RegExp(String.fromCharCode(27) + '\\\\[[0-9;?]*[ -/]*[@-~]', 'g');
function clean(s){
  return String(s || '').replace(ANSI, '').replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
}
function paint(text){
  if(term.textContent === text) return;
  term.textContent = text;
  term.scrollTop = term.scrollHeight;
}
async function tick(){
  try {
    const r = await fetch(base + '/__api/runs/' + encodeURIComponent(id));
    if(r.ok){
      const m = await r.json();
      paint(clean(m.log || ''));
      statusEl.textContent = LABELS[m.status] || m.status || '';
      dot.className = 'rundot ' + (m.status || '');
      if(m.plugin) pluginEl.textContent = m.plugin;
      if(m.status !== 'running') return;
    }
  } catch (e) { /* ignore */ }
  setTimeout(tick, 700);
}
tick();
`;
  return shell(t('ai_site.run.title'),
    `<header><h1>${esc(t('ai_site.run.title'))}</h1><a href="${esc(base || '/')}">${esc(t('ai_site.title'))}</a></header>
<main class="runwrap">
<div class="runbar"><span id="dot" class="rundot running"></span><span id="rstatus">${esc(t('ai_site.run.status.running'))}</span><span class="muted" id="rplugin"></span></div>
<pre id="term" class="term"></pre>
</main><script>${script}</script>`);
}
