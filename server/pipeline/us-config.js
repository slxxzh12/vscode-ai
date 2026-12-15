import fs from 'node:fs';
import path from 'node:path';

// agent：留空时使用工作流文件夹 .workflow.json 的 agent，未配置则走默认 agent。
// workflow：代码生成按哪个工作流分步执行；deliveryFrom：从该步骤起交给 shell（AI 只跑它之前的 AI 步骤）。
export const DEFAULT_US_CONFIG = {
  autoDev: false, autoPr: true, autoMerge: true, watch: false, baseBranch: 'master',
  agent: '', workflow: '开发工作流', deliveryFrom: '提交代码',
  gateCheck: false,
};

export function normalizeUsConfig(raw) {
  const autoDev = raw?.autoDev === true;
  const baseBranch = String(raw?.baseBranch ?? '').trim() || 'master';
  const agent = String(raw?.agent ?? '').trim();
  const workflow = String(raw?.workflow ?? '').trim() || '开发工作流';
  const deliveryFrom = String(raw?.deliveryFrom ?? '').trim() || '提交代码';
  const autoPr = raw?.autoPr !== false;
  // 自动合并依赖先发起 PR/MR；未发起时不能合并。
  const autoMerge = autoPr && raw?.autoMerge === true;
  // 方案门禁（pregate.json 校验）默认关闭；显式设 true 才开启。
  const gateCheck = raw?.gateCheck === true;
  // 方案监控依赖自动编码能力：自动开发关闭时监控也一并关闭。
  return { autoDev, autoPr, autoMerge, watch: autoDev && raw?.watch === true, baseBranch, agent, workflow, deliveryFrom, gateCheck };
}

export function createUsConfigStore({ file, logger = console } = {}) {
  function read() {
    try {
      if (!file || !fs.existsSync(file)) return { ...DEFAULT_US_CONFIG };
      return normalizeUsConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      logger?.warn?.('us-config load failed', (e && e.message) || e);
      return { ...DEFAULT_US_CONFIG };
    }
  }
  function write(input) {
    const cfg = normalizeUsConfig(input);
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    }
    return cfg;
  }
  return { read, write };
}
