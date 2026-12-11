// 直接往调度器队列加一个「跑代码生成工作流」的任务：type=shell + noAi(不喂 AI)，
// 命令用 JS 编排器 run-workflow-steps.mjs 把代码生成工作流的步骤从前往后依次跑。
// 用法：
//   node 100_检查并加任务.js --base=http://127.0.0.1:33333 --orchestrator=<run-workflow-steps.mjs 绝对路径>
//        --workflows-dir=<端口数据目录>/workflows --workflow=<代码生成工作流目录名> --cwd=<代码仓> [--name=...]
(function () {
  function getArg(k) {
    var a = process.argv.find(function (x) { return x.indexOf('--' + k + '=') === 0; });
    return a ? a.slice(k.length + 3) : '';
  }
  var base = getArg('base') || process.env.DEVFLOW_BASE || 'http://127.0.0.1:22222';
  var orchestrator = getArg('orchestrator');
  var workflowsDir = getArg('workflows-dir');
  var workflow = getArg('workflow');
  var cwd = getArg('cwd');
  var name = getArg('name') || '代码生成任务';
  if (!orchestrator || !workflowsDir || !workflow) {
    console.error('缺少 --orchestrator / --workflows-dir / --workflow'); process.exit(1);
  }
  function q(s) { return '"' + String(s).replace(/"/g, '\\"') + '"'; }
  var command = 'node ' + q(orchestrator) + ' --dir=' + q(workflowsDir) + ' --workflow=' + q(workflow) + (cwd ? ' --cwd=' + q(cwd) : '');
  var body = {
    name: name, enabled: true, type: 'shell', noAi: true, command: command,
    schedule: { mode: 'interval', interval: { every: 30, unit: 'minute' } },
  };
  if (cwd) body.cwd = cwd;
  fetch(base + '/api/scheduler/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.json(); }).then(function (created) {
      var id = (created && created.task && created.task.id) || (created && created.id) || '';
      if (!id) { console.error('创建任务失败:', JSON.stringify(created)); process.exit(1); }
      return fetch(base + '/api/scheduler/tasks/' + encodeURIComponent(id) + '/run', { method: 'POST' })
        .then(function (r) { return r.json(); }).catch(function () { return {}; })
        .then(function (run) { console.log(JSON.stringify({ ok: true, taskId: id, command: command, run: run })); });
    }).catch(function (e) { console.error('E:', (e && e.message) || e); process.exit(1); });
})();
