// 检测 Git offset → 逐仓逐 US 调 /api/pipeline/run 入队 codegen 作业。纯脚本，不经过 AI。
// 用法：node 100_检查并加任务.js [--port=33333]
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
  // 读取同目录的「000_参数配置.md」：只认 `键: 值` 行（# 开头为注释，markdown 其他内容忽略）。
  // 文件缺失/留空时全部用默认值，保证升级前的老数据目录照常工作。
  function readParams() {
    var out = {};
    try {
      var txt = fs.readFileSync(path.join(__dirname, '000_参数配置.md'), 'utf8');
      txt.split(/\r?\n/).forEach(function (line) {
        var m = /^\s*([A-Za-z_][\w-]*)\s*[:=]\s*(.*?)\s*$/.exec(line);
        if (m) out[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, '');
      });
    } catch (e) { /* 无参数文件：用默认 */ }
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

  var US_RE = /^US\d{6}-(?:\d{8}|\d{4})-/i;
  var F_RE = /^F\d{4}-/i;
  function usRef(line) {
    var segs = String(line || '').replace(/\\/g, '/').split('/').filter(Boolean);
    if (!segs.length) return '';
    if (US_RE.test(segs[0])) return segs[0];
    if (F_RE.test(segs[0]) && segs[1] && US_RE.test(segs[1])) return segs[0] + '/' + segs[1];
    return '';
  }
  function readOffset(dir) {
    try { var t = fs.readFileSync(path.join(dir, '.devflow-offset'), 'utf8').trim(); if (t) return t.split(/\s+/)[0]; } catch (e) { /* ignore */ }
    try { return JSON.parse(fs.readFileSync(path.join(dir, '.devflow-monitor.json'), 'utf8')).lastCommit || ''; } catch (e) { return ''; }
  }
  function changedUs(dir, baseCommit) {
    if (!baseCommit) return null;
    var out;
    try {
      out = git(dir, ['-c', 'core.quotepath=false', 'log', '--reverse', '--relative', '--name-only', '--pretty=format:__C__', baseCommit + '..HEAD', '--', '.']);
    } catch (e) { return null; }
    var seen = {}, list = [];
    out.split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line || line === '__C__') return;
      if (/(^|\/)(void\.done|doc-gate-failed\.json)$/i.test(line)) return;
      var ref = usRef(line);
      if (!ref || seen[ref]) return;
      try { if (!fs.statSync(path.join(dir, ref)).isDirectory()) return; } catch (e) { return; }
      seen[ref] = 1; list.push(ref);
    });
    return list;
  }
  function post(p, body) {
    return fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  // enqueue=false 时只打印计划（干跑），不改 offset、不入队。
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
      if (doPull) {
        try { git(docsDir, ['checkout', branch]); } catch (e) { /* ignore */ }
        try { git(docsDir, ['fetch', 'origin', branch]); } catch (e) { /* ignore */ }
        try {
          var clean = !git(docsDir, ['status', '--porcelain']);
          if (clean) {
            try { git(docsDir, ['rebase', 'origin/' + branch]); }
            catch (e) { try { git(docsDir, ['rebase', '--abort']); } catch (e2) { /* ignore */ } }
          } else {
            try { git(docsDir, ['pull', '--ff-only', 'origin', branch]); } catch (e) { /* ignore */ }
          }
        } catch (e) { /* ignore */ }
      }
      var head = '';
      try { head = git(docsDir, ['rev-parse', 'HEAD']); } catch (e) { head = ''; }
      var baseCommit = readOffset(docsDir);
      if (!baseCommit) return run({ id: p.id, baseline: true, head: head });
      var usList = changedUs(docsDir, baseCommit);
      if (usList === null) return null;
      return usList.reduce(function (chain, us) {
        return chain.then(function () { return run({ id: p.id, us: us, head: head }); });
      }, Promise.resolve());
    }));
  }).then(function () { console.log(JSON.stringify({ ok: true })); })
    .catch(function (e) { console.error('E:', (e && e.message) || e); process.exit(1); });
})();
