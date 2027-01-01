// Scan plan directories from the configured detection start date and enqueue codegen jobs per US via /api/pipeline/run. Pure script, no AI.
// Usage: node 100_Check_tasks.js [--port=33333]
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
  // Read 000_Parameter_config.md in the same folder: only `key: value` lines (comments start with #).
  function readParams() {
    var out = {};
    try {
      var txt = fs.readFileSync(path.join(__dirname, '000_Parameter_config.md'), 'utf8');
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
    var doing = {};
    try {
      listUsDirs(dir).forEach(function (us) {
        var f = path.join(dir, us, 'void.doing');
        try { doing[f] = fs.readFileSync(f, 'utf8'); } catch (e) { /* no marker */ }
      });
    } catch (e) { /* ignore */ }
    function restoreDoing() {
      Object.keys(doing).forEach(function (f) {
        try {
          if (!fs.existsSync(f)) {
            fs.mkdirSync(path.dirname(f), { recursive: true });
            fs.writeFileSync(f, doing[f], 'utf8');
          }
        } catch (e) { /* ignore */ }
      });
    }
    try {
      git(dir, ['fetch', 'origin', branch]);
    } catch (e) {
      restoreDoing();
      return false;
    }
    try {
      // Stash only tracked changes; keep untracked new plan folders so the scanner can detect them.
      var dirty = !!git(dir, ['status', '--porcelain', '--untracked-files=no']);
      if (dirty) {
        try { git(dir, ['stash', 'push', '-m', 'devflow-auto-pull ' + new Date().toISOString()]); } catch (e) { /* continue; force-align below */ }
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
      restoreDoing();
      return true;
    } catch (e) {
      try { git(dir, ['rebase', '--abort']); } catch (e2) { /* ignore */ }
      try { git(dir, ['merge', '--abort']); } catch (e2) { /* ignore */ }
      restoreDoing();
      return false;
    }
  }
  // Pull plans from remote personal branches (not yet merged into the monitored branch) into the local solution dir.
  function pullBranchPlans(dir, baseBranch, startRaw) {
    try {
      git(dir, ['fetch', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
    } catch (e) { return; }
    var repoRoot = '';
    try { repoRoot = git(dir, ['rev-parse', '--show-toplevel']); } catch (e) { repoRoot = ''; }
    if (!repoRoot) return;
    var rel = path.relative(path.resolve(repoRoot), path.resolve(dir)).replace(/\\/g, '/').replace(/\/+$/, '');
    if (!rel || rel.indexOf('..') === 0) return;
    var prefix = rel + '/';
    var refs = '';
    try { refs = git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']); } catch (e) { refs = ''; }
    var start = startDigits(startRaw) || startDigits(localYmd());
    var startMs = startTimestampMs(startRaw);
    var branches = String(refs || '').split(/\r?\n/).map(function (s) { return s.trim(); })
      .filter(function (b) { return b && b.indexOf('origin/') === 0 && b !== 'origin/HEAD' && b !== 'origin/' + baseBranch; });
    branches.forEach(function (ref) {
      var files = [];
      try {
        var raw = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', ref, '--', rel], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
        files = raw.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      } catch (e) { return; }
      var groups = {};
      files.forEach(function (fp) {
        if (fp.indexOf(prefix) !== 0) return;
        var segs = fp.slice(prefix.length).split('/');
        var us = '';
        if (US_RE.test(segs[0])) us = segs[0];
        else if (F_RE.test(segs[0]) && segs[1] && US_RE.test(segs[1])) us = segs[0] + '/' + segs[1];
        if (!us) return;
        var rest = segs.slice(us.split('/').length).join('/');
        if (!rest) return;
        (groups[us] = groups[us] || []).push({ repoPath: fp, relPath: rest });
      });
      Object.keys(groups).forEach(function (us) {
        var commitSec = 0;
        try { commitSec = Number(String(git(dir, ['log', '-1', '--format=%ct', ref, '--', prefix + us])).trim()) || 0; } catch (e) { commitSec = 0; }
        if (startMs !== null) {
          if (!commitSec || commitSec * 1000 < startMs) return;
        } else {
          var date = parseUsDate(us);
          if (!date || date < start) return;
        }
        groups[us].forEach(function (it) {
          if (/(^|\/)(void\.done|void\.doing|doc-gate-failed\.json|doc-gate-failed\.md)$/i.test(it.relPath)) return;
          var data;
          try { data = execFileSync('git', ['-C', dir, 'show', ref + ':' + it.repoPath], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 }); } catch (e) { return; }
          var outPath = path.join(dir, us, it.relPath);
          try {
            if (fs.existsSync(outPath)) {
              var prev = fs.readFileSync(outPath);
              if (prev.equals(data)) return;
            }
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, data);
          } catch (e) { /* ignore */ }
        });
      });
    });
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
  function startTimestampMs(raw) {
    var s = String(raw || '').trim();
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    if (!validYmd(m[1] + m[2] + m[3])) return null;
    var hh = Number(m[4]), mi = Number(m[5]), ss = Number(m[6] || '0');
    if (!(hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59 && ss >= 0 && ss <= 59)) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hh, mi, ss, 0).getTime();
  }
  function newestMtimeMs(dir) {
    var max = 0;
    var skip = { '.git': 1, node_modules: 1, 'void.done': 1, 'void.doing': 1 };
    var stack = [dir];
    var count = 0;
    while (stack.length && count < 20000) {
      var cur = stack.pop();
      var entries;
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { continue; }
      entries.forEach(function (e) {
        if (skip[e.name]) return;
        var full = path.join(cur, e.name);
        if (e.isDirectory()) { stack.push(full); return; }
        if (!e.isFile()) return;
        count += 1;
        try {
          var st = fs.statSync(full);
          if (st.mtimeMs > max) max = st.mtimeMs;
        } catch (e2) { /* ignore */ }
      });
    }
    if (!max) {
      try { max = fs.statSync(dir).mtimeMs; } catch (e3) { max = 0; }
    }
    return max;
  }
  function planUpdatedAtMs(docsDir, us) {
    try {
      var out = git(docsDir, ['log', '-1', '--format=%ct', '--', us]);
      var sec = Number(String(out || '').trim());
      if (isFinite(sec) && sec > 0) return sec * 1000;
    } catch (e) { /* fall through */ }
    return newestMtimeMs(path.join(docsDir, us));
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
  function hasDoing(dir) {
    try { return fs.existsSync(path.join(dir, 'void.doing')); } catch (e) { return false; }
  }
  function doneUpdatedAtMs(dir) {
    try {
      var txt = fs.readFileSync(path.join(dir, 'void.done'), 'utf8');
      var m = txt.match(/^[ \t]*updatedAt[ \t]*=[ \t]*(.+)$/im);
      if (m) {
        var t = Date.parse(m[1].trim());
        if (isFinite(t) && t > 0) return t;
      }
    } catch (e) { /* fall through */ }
    try { return fs.statSync(path.join(dir, 'void.done')).mtimeMs; } catch (e2) { return 0; }
  }
  function planUpdatedAfterDone(docsDir, us) {
    var usDir = path.join(docsDir, us);
    if (!hasDoneSuccess(usDir)) return true;
    var doneAt = doneUpdatedAtMs(usDir);
    var planAt = planUpdatedAtMs(docsDir, us);
    return !!(planAt && doneAt && planAt > doneAt);
  }
  function writeSkippedDone(docsDir, us, startRaw) {
    var usDir = path.join(docsDir, us);
    try {
      if (fs.existsSync(path.join(usDir, 'void.done'))) return false;
      if (hasDoing(usDir)) return false;
      fs.mkdirSync(usDir, { recursive: true });
      var lines = [
        '# void.done - plan progress marker (auto-generated, do not edit)',
        'us=' + us,
        'status=success',
        'error=',
        'skipped=true',
        'reason=before-detect-start',
        'detectStartDate=' + String(startRaw || ''),
        'updatedAt=' + new Date().toISOString(),
      ];
      fs.writeFileSync(path.join(usDir, 'void.done'), lines.join('\n') + '\n', 'utf8');
      return true;
    } catch (e) { return false; }
  }
  var RETRY_COOLDOWN_MS = 60 * 1000;
  var MAX_AUTO_ATTEMPTS = 3;
  function isCoolingDown(it, now) {
    if (!it || it.status !== 'failed') return false;
    if (it.gateBlocked === true) return true;
    if (/^doc-gate:/i.test(String(it.error || ''))) return true;
    if ((Number(it.attempts) || 0) >= MAX_AUTO_ATTEMPTS) return true;
    var last = Number(it.finishedAt || it.lastRunAt || 0);
    return !!(last && now - last < RETRY_COOLDOWN_MS);
  }
  function scanTargets(docsDir, startRaw, items) {
    var start = startDigits(startRaw) || startDigits(localYmd());
    if (!start) return [];
    var startMs = startTimestampMs(startRaw);
    var now = Date.now();
    var out = [];
    listUsDirs(docsDir).forEach(function (us) {
      if (startMs !== null) {
        var updated = planUpdatedAtMs(docsDir, us);
        if (!updated || updated < startMs) {
          if (updated && updated < startMs) writeSkippedDone(docsDir, us, startRaw);
          return;
        }
      } else {
        var date = parseUsDate(us);
        if (!date || date < start) {
          if (date && date < start) writeSkippedDone(docsDir, us, startRaw);
          return;
        }
      }
      if (hasDoing(path.join(docsDir, us))) return;
      if (hasDoneSuccess(path.join(docsDir, us)) && !planUpdatedAfterDone(docsDir, us)) return;
      var it = items && items[us] ? items[us] : null;
      var st = it ? it.status : '';
      if (st === 'pending' || st === 'running') return;
      if (isCoolingDown(it, now)) return;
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

  function startScan() {
  // Merge monitor: check merge requests recorded in void.doing for conflicts / merge completion (server-side cooldown).
  var mergeMonitorScan = doEnqueue
    ? post('/api/pipeline/merge-monitor/scan', {}).catch(function () { return null; })
    : Promise.resolve(null);

  return fetch(base + '/api/pipeline/pipelines').then(function (r) { return r.json(); }).then(function (d) {
    var list = (d && d.pipelines) || [];
    return Promise.all(list.map(function (p) {
      var cfg = p.config || {};
      var jobs = [];
      if (!cfg.watch || !cfg.autoDev) return Promise.all(jobs);
      var docsDir = String(p.solutionDir || '').trim();
      if (!docsDir) return Promise.all(jobs);
      var branch = String(cfg.baseBranch || 'master').trim() || 'master';
      var startRaw = String(cfg.detectStartDate || '').trim() || localYmd();
      jobs.push(getState(p.id).then(function (st) {
        var items = (st && st.items) || {};
        var now = Date.now();
        var busy = Object.keys(items).some(function (k) {
          var it = items[k];
          return it && (it.status === 'running' || isCoolingDown(it, now));
        });
        // Keep the working tree intact while a job is running or a failed item is about to auto-retry.
        if (doPull && !busy) {
          pullLatest(docsDir, branch);
          pullBranchPlans(docsDir, branch, startRaw);
        }
        var targets = scanTargets(docsDir, startRaw, items);
        return targets.reduce(function (chain, us) {
          return chain.then(function () { return run({ id: p.id, us: us }); });
        }, Promise.resolve());
      }));
      return Promise.all(jobs);
    }));
  }).then(function () { return mergeMonitorScan; }).then(function () { console.log(JSON.stringify({ ok: true })); });
  }

  fetch(base + '/api/scheduler/leader')
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(function (lead) {
      if (!lead || lead.isLeader !== true) { console.log(JSON.stringify({ skipped: 'not-leader' })); return null; }
      return startScan();
    })
    .catch(function (e) { console.error('E:', (e && e.message) || e); process.exit(1); });
})();
