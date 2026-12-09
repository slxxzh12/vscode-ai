import fs from 'node:fs';
import path from 'node:path';

// agent：代码生成使用的 agent 名（不写死在逻辑里，便于不同内部仓库/提交目标配置不同 agent，如 gitee_developer）。
export const DEFAULT_US_CONFIG = { autoDev: false, autoMerge: true, watch: false, baseBranch: 'master', agent: 'developer' };

export function normalizeUsConfig(raw) {
  const autoDev = raw?.autoDev === true;
  const baseBranch = String(raw?.baseBranch ?? '').trim() || 'master';
  const agent = String(raw?.agent ?? '').trim() || 'developer';
  // 方案监控依赖自动编码能力：自动开发关闭时监控也一并关闭。
  return { autoDev, autoMerge: raw?.autoMerge === true, watch: autoDev && raw?.watch === true, baseBranch, agent };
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
