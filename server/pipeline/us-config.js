import fs from 'node:fs';
import path from 'node:path';

// agent：留空时使用工作流文件夹 .workflow.json 的 agent，未配置则走默认 agent。
// workflow：代码生成按哪个工作流分步执行；deliveryFrom：从该步骤起交给 shell（AI 只跑它之前的 AI 步骤）。
export const GIT_PROVIDERS = ['auto', 'gitee', 'github', 'gitlab', 'workflow'];

export const DEFAULT_US_CONFIG = {
  autoDev: false, autoMerge: true, watch: false, reviewMonitor: false, baseBranch: 'master', gitProvider: 'auto',
  detectStartDate: '',
  agent: '', workflow: '开发工作流', deliveryFrom: '提交代码',
  gateCheck: false,
};

// 检测开始时间归一化：接受 YYYY-MM-DD / YYYYMMDD，或带时分秒的 YYYY-MM-DD HH:mm[:ss]；非法回退空串
export function normalizeDetectStartDate(raw) {
  const s = String(raw ?? '').trim();
  const dateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
  const withTime = !dateOnly
    ? s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/)
    : null;
  const m = dateOnly || withTime;
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  if (!withTime) return `${m[1]}-${m[2]}-${m[3]}`;
  const hh = Number(m[4]);
  const mi = Number(m[5]);
  const ss = Number(m[6] ?? '0');
  if (!(hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59 && ss >= 0 && ss <= 59)) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${m[1]}-${m[2]}-${m[3]} ${p(hh)}:${p(mi)}:${p(ss)}`;
}

export function normalizeUsConfig(raw) {
  const autoDev = raw?.autoDev === true;
  const baseBranch = String(raw?.baseBranch ?? '').trim() || 'master';
  const gitProviderRaw = String(raw?.gitProvider ?? '').trim().toLowerCase();
  const gitProvider = GIT_PROVIDERS.includes(gitProviderRaw) ? gitProviderRaw : 'auto';
  const detectStartDate = normalizeDetectStartDate(raw?.detectStartDate);
  const agent = String(raw?.agent ?? '').trim();
  const workflow = String(raw?.workflow ?? '').trim() || '开发工作流';
  const deliveryFrom = String(raw?.deliveryFrom ?? '').trim() || '提交代码';
  // 方案门禁（pregate.json 校验）默认关闭；显式设 true 才开启。
  const gateCheck = raw?.gateCheck === true;
  // 方案监控依赖自动编码能力：自动开发关闭时监控也一并关闭。
  // Review 意见与冲突监控独立开关，不依赖自动开发。
  return { autoDev, autoMerge: raw?.autoMerge === true, watch: autoDev && raw?.watch === true, reviewMonitor: raw?.reviewMonitor === true, baseBranch, gitProvider, detectStartDate, agent, workflow, deliveryFrom, gateCheck };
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
