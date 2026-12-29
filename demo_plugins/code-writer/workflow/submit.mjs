import fs from 'node:fs';
import path from 'node:path';

const api = String(process.env.DEVFLOW_API_BASE || '').replace(/\/+$/, '');
function fail(msg) {
  try {
    fs.mkdirSync(path.join(process.cwd(), 'output'), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'output', 'report.md'), `# 写代码执行失败\n\n${msg}\n`, 'utf8');
  } catch { /* ignore */ }
  console.error(msg);
  process.exit(1);
}
if (!api) fail('DEVFLOW_API_BASE 未设置');

async function jget(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(body.error || body.message || `HTTP ${res.status}`));
  return body;
}
async function jpost(url, obj) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(body.error || body.message || `HTTP ${res.status}`));
  return body;
}

let input = {};
try { input = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'input.json'), 'utf8')); } catch { input = {}; }
const us = String(input.us || '').trim();
const dts = String(input.dts || '').trim();
const planZip = String(input.planZip || '').trim();
const mergeUrl = String(input.mergeUrl || '').trim();

try {
  if (!us || !dts) fail('缺少 us 或 dts');
  if (!planZip && !mergeUrl) fail('需要上传方案 zip 或填写合并请求链接（mergeUrl）');

  const pipeList = await jget(`${api}/api/pipeline/pipelines`);
  const pipelines = Array.isArray(pipeList.pipelines) ? pipeList.pipelines : [];
  const pipe = pipelines.find((p) => p && p.id === pipeList.activeId) || pipelines[0];
  if (!pipe) fail('没有可用的代码流水线');
  const paths = { id: pipe.id, solutionDir: pipe.solutionDir, codeDir: pipe.codeDir, verifyDir: pipe.verifyDir };

  let uploaded;
  if (planZip) {
    const zipPath = path.resolve(process.cwd(), planZip);
    const buf = fs.readFileSync(zipPath);
    const q = new URLSearchParams({ id: pipe.id, us, dts });
    const res = await fetch(`${api}/api/pipeline/upload-plan?${q.toString()}`, {
      method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: buf,
    });
    uploaded = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(String(uploaded.error || uploaded.message || `HTTP ${res.status}`));
  } else {
    uploaded = await jpost(`${api}/api/pipeline/upload-plan-url`, { id: pipe.id, us, dts, url: mergeUrl });
  }

  const started = await jpost(`${api}/api/pipeline/start-plan-task`, { id: pipe.id, us, dts });
  const jobId = String(started.jobId || '');
  let job = null;
  if (jobId) {
    for (;;) {
      const r = await jget(`${api}/api/scheduler/jobs/${encodeURIComponent(jobId)}`);
      job = r.job || null;
      const st = Number(job && job.status);
      if (st !== 0 && st !== 3 && st !== 4) break;
      await new Promise((r2) => setTimeout(r2, 10000));
    }
  }

  let jobResult = null;
  try { jobResult = job && job.result ? JSON.parse(job.result) : null; } catch { jobResult = job ? job.result : null; }
  const ok = job ? Number(job.status) === 1 : true;
  const lines = [
    '# 写代码执行结果',
    '',
    `- 结果：${jobId ? (ok ? '成功' : `失败（status=${job.status}）`) : '已提交任务'}`,
    `- 流水线：${pipe.id} ${pipe.name || ''}`,
    `- 方案目录（solutionDir）：${paths.solutionDir}`,
    `- 代码仓（codeDir）：${paths.codeDir}`,
    `- 验证文档目录（verifyDir）：${paths.verifyDir || '（未配置）'}`,
    `- US：${us}`,
    `- DTS：${dts}`,
    `- 来源：${planZip ? `zip ${planZip}` : `合并请求 ${mergeUrl}`}`,
    `- 上传文件数：${uploaded && uploaded.files ? uploaded.files : '（zip）'}`,
    `- 任务：${started.taskId || ''}`,
    `- 作业：${jobId || ''}`,
    ...(jobResult && (jobResult.error || jobResult.reason) ? [`- 作业信息：${jobResult.error || jobResult.reason}`] : []),
    '',
  ];
  fs.mkdirSync(path.join(process.cwd(), 'output'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), 'output', 'report.md'), lines.join('\n'), 'utf8');
  console.log(JSON.stringify({ ok, paths, uploaded, started, job }, null, 2));
} catch (e) {
  fail(String((e && e.message) || e));
}
