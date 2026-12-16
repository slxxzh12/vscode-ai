// Scan plan directories from the configured detection start date and enqueue codegen jobs per US via /api/pipeline/run. Pure script, no AI.
// Usage: node 100_检查并加任务.js [--port=33333]
(function () {
  var { execFileSync } = require('node:child_process');
  var fs = require('node:fs');
  var path = require('node:path');

  function arg(k, d) {
    var a = process.argv.find(function (x) { return x.indexOf('--' + k + '=') === 0; });
    return a ? a.slice(k.length + 3) : d;
  }
  function defaultPort() {
    try { return fs.readFileSync(path.join(process.cwd(), 'data', 'port.txt'), 'utf8').trim() || '22222'; }
    catch (e) { return process.env.DEVFLOW_PORT || '22222'; }
  }
  // Read 000_参数配置.md in the same folder: only `key: value` lines (comments start with #).
  function readParams() {
    var out = {};
    try {
      var txt = fs.readFileSync(path.join(__dirname, '000_参数配置.md'), 'utf8');
      txt.split(/\r?\n/).forEach(function (line) {
        var m = /^\s*([A-Za-z_][\w-]*)\s*[:=]\s*(.*?)\s*$/.exec(line);
        if (m) out[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, '');
      });
    } catch (e) { /* no params file: use defaults */ }
    return out;
  }
  function asBool(v, dft) {
    if (v == null || v === '') return dft;
    return /^(1|true|yes|on)$/i.test(String(v).trim());
  }
  var params = readParams();
  var port = String(params.port || '').trim() || arg('port') || process.env.DEVFLOW_PORT || defaultPort();
  var doPull = asBool(params.pull, true);
  var doEnqueue = asBool(params.enqueue, true);
  var base = 'http://127.0.0.1:' + port;

  function git(dir, a) {
    return execFileSync('git', ['-C', dir].concat(a), { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  }
  // Force-sync the docs repo to the remote tip: never skip pull just because the local worktree is dirty or has unpushed commits.
  // 1) fetch; 2) stash local/untracked changes (kept, not lost); 3) back up unpushed commits to a backup branch; 4) force-align to FETCH_HEAD.
  function safeRef(s) { return String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-'); }
  function pullLatest(dir, branch) {
    try {
      git(dir, ['fetch', 'origin', branch]);
    } catch (e) {
      return false;
    }
    try {
      var dirty = !!git(dir, ['status', '--porcelain']);
      if (dirty) {
        try { git(dir, ['stash', 'push', '-u', '-m', 'devflow-auto-pull ' + new Date().toISOString()]); } catch (e) { /* continue; force-align below */ }
      }
      var head = git(dir, ['rev-parse', 'HEAD']);
      var fetched = git(dir, ['rev-parse', 'FETCH_HEAD']);
      if (head && fetched && head !== fetched) {
        var isAncestor = false;
        try { git(dir, ['merge-base', '--is-ancestor', head, fetched]); isAncestor = true; } catch (e) { isAncestor = false; }
        if (!isAncestor) {
          try { git(dir, ['branch', '-f', 'backup/auto-pull-' + safeRef(branch) + '-' + Date.now(), head]); } catch (e) { /* ignore */ }
        }
      }
      git(dir, ['checkout', '-f', '-B', branch, fetched]);
      git(dir, ['reset', '--hard', fetched]);
      return true;
    } catch (e) {
      try { git(dir, ['rebase', '--abort']); } catch (e2) { /* ignore */ }
      try { git(dir, ['merge', '--abort']); } catch (e2) { /* ignore */ }
      return false;
    }
  }
  function localYmd(d) {
    d = d || new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function validYmd(ymd) {
    var m = String(ymd || '').match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return false;
    var y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
    var dt = new Date(Date.UTC(y, mo - 1, day));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === day;
  }
  var US_RE = /^US\d{6}-(\d{8}|\d{4})-/i;
  var F_RE = /^F\d{4}-/i;
  function parseUsDate(us) {
    var seg = String(us || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
    var m = seg.match(US_RE);
    if (!m) return '';
    var ymd = m[1].length === 8 ? m[1] : (m[1] + '0101');
    return validYmd(ymd) ? ymd : '';
  }
  function startDigits(raw) {
    var s = String(raw || '').trim();
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return '';
    var ymd = m[1] + m[2] + m[3];
    return validYmd(ymd) ? ymd : '';
  }
  function listUsDirs(root) {
    var entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return []; }
    var out = [];
    entries.forEach(function (e) {
      if (!e.isDirectory()) return;
      if (US_RE.test(e.name)) { out.push(e.name); return; }
      if (!F_RE.test(e.name)) return;
      var children;
      try { children = fs.readdirSync(path.join(root, e.name), { withFileTypes: true }); } catch (e) { return; }
      children.forEach(function (c) {
        if (c.isDirectory() && US_RE.test(c.name)) out.push(e.name + '/' + c.name);
      });
    });
    return out.sort(function (a, b) { return a.localeCompare(b, 'zh-CN'); });
  }
  function hasDoneSuccess(dir) {
    try {
      var txt = fs.readFileSync(path.join(dir, 'void.done'), 'utf8');
      return txt.split(/\r?\n/).some(function (line) {
        return /^[ \t]*status[ \t]*=[ \t]*success[ \t]*$/i.test(line);
      });
    } catch (e) { return false; }
  }
  var MAX_AUTO_ATTEMPTS = 3;
  var AUTO_RETRY_COOLDOWN_MS = 60 * 1000;
  function isAutoRetryableFailure(it, now) {
    if (!it || it.status !== 'failed') return false;
    if (it.gateBlocked === true) return false;
    if (/^doc-gate:/i.test(String(it.error || ''))) return false;
    if ((Number(it.attempts) || 0) >= MAX_AUTO_ATTEMPTS) return false;
    var last = Number(it.finishedAt || it.lastRunAt || 0);
    if (last && now - last < AUTO_RETRY_COOLDOWN_MS) return false;
    return true;
  }
  function scanTargets(docsDir, startRaw, items) {
    var start = startDigits(startRaw) || startDigits(localYmd());
    if (!start) return [];
    var now = Date.now();
    var out = [];
    listUsDirs(docsDir).forEach(function (us) {
      var date = parseUsDate(us);
      if (!date || date < start) return;
      if (hasDoneSuccess(path.join(docsDir, us))) return;
      var it = items && items[us] ? items[us] : null;
      var st = it ? it.status : '';
      if (st === 'pending' || st === 'running') return;
      if (st === 'failed' && !isAutoRetryableFailure(it, now)) return;
      out.push(us);
    });
    return out;
  }
  function getState(id) {
    return fetch(base + '/api/pipeline/state?id=' + encodeURIComponent(id))
      .then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; });
  }
  function post(p, body) {
    return fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  // enqueue=false: dry run, print planned actions only, do not enqueue or mutate state.
  function run(action) {
    if (doEnqueue) return post('/api/pipeline/run', action);
    console.log(JSON.stringify({ dryRun: true, action: action }));
    return Promise.resolve({ dryRun: true });
  }

  fetch(base + '/api/pipeline/pipelines').then(function (r) { return r.json(); }).then(function (d) {
    var list = (d && d.pipelines) || [];
    return Promise.all(list.map(function (p) {
      var cfg = p.config || {};
      if (!cfg.watch || !cfg.autoDev) return null;
      var docsDir = String(p.solutionDir || '').trim();
      if (!docsDir) return null;
      var branch = String(cfg.baseBranch || 'master').trim() || 'master';
      var startRaw = String(cfg.detectStartDate || '').trim() || localYmd();
      return getState(p.id).then(function (st) {
        var items = (st && st.items) || {};
        var now = Date.now();
        var busy = Object.keys(items).some(function (k) {
          var it = items[k];
          return it && (it.status === 'running' || isAutoRetryableFailure(it, now));
        });
        // Keep the working tree intact while a job is running or a failed item is about to auto-retry.
        if (doPull && !busy) pullLatest(docsDir, branch);
        var targets = scanTargets(docsDir, startRaw, items);
        return targets.reduce(function (chain, us) {
          return chain.then(function () { return run({ id: p.id, us: us }); });
        }, Promise.resolve());
      });
    }));
  }).then(function () { console.log(JSON.stringify({ ok: true })); })
    .catch(function (e) { console.error('E:', (e && e.message) || e); process.exit(1); });
})();
