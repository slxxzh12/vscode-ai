import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readWorkflowsDir, normLang, resolveLangRoot, readWorkflowMeta } from './workflow-store.js';
import { getLocale } from './i18n.js';
import { parseTitleMarkers } from './scheduler/trace-id.js';
import { parseRetention } from './scheduler/retention.js';

// 定时工作流库（workflows_timer）：与 workflows 同样的 2 级结构，工作流「目录名」可带标记：
//   【Timer：YYYYMMDDHHmmss】 一次性到点执行（保留解析，执行接线暂缓）
//   【Every：1h】/【Every：30m】/【Every：2h】/【Every：1d】 周期执行（映射成调度周期任务）
//   【Clean：30m】 最长保存/清理时间（任务完成后到期清理；缺省按调度粒度默认值）
// 全角冒号；时间按本地时间。展示名 label 保持原样（标题里就带日期/周期）。
const UNIT_ALIAS = {
  s: 'second', sec: 'second', second: 'second', seconds: 'second',
  m: 'minute', min: 'minute', minute: 'minute', minutes: 'minute',
  h: 'hour', hr: 'hour', hour: 'hour', hours: 'hour',
  d: 'day', day: 'day', days: 'day',
};

const DAY_NUM = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };
// 【Weekly：5-17：00】→ 每周五 17:00（数字 1-7 表示周一到周日）
export function parseWeekly(label) {
  const markers = [...String(label || '').matchAll(/【([^】]+)】/g)].map((m) => m[1].trim());
  for (const m of markers) {
    const w = /^Weekly\s*[:：]\s*([1-7])\s*-\s*(\d{1,2})\s*[:：]\s*(\d{1,2})$/i.exec(m);
    if (!w) continue;
    const day = Number(w[1]);
    const hh = Number(w[2]); const mm = Number(w[3]);
    if (!(day >= 1 && day <= 7) || hh > 23 || mm > 59) continue;
    return { at: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0'), weekdays: [day] };
  }
  return null;
}

// 【Monthly：1-09：00】→ 每月 1 日 09:00
export function parseMonthly(label) {
  const markers = [...String(label || '').matchAll(/【([^】]+)】/g)].map((m) => m[1].trim());
  for (const m of markers) {
    const mo = /^Monthly\s*[:：]\s*(\d{1,2})\s*-\s*(\d{1,2})\s*[:：]\s*(\d{1,2})$/i.exec(m);
    if (!mo) continue;
    const day = Number(mo[1]); const hh = Number(mo[2]); const mm = Number(mo[3]);
    if (!(day >= 1 && day <= 31) || hh > 23 || mm > 59) continue;
    return { at: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0'), day };
  }
  return null;
}

// 【Daily：08：00】→ 每天 08:00
export function parseDaily(label) {
  const markers = [...String(label || '').matchAll(/【([^】]+)】/g)].map((m) => m[1].trim());
  for (const m of markers) {
    const d = /^Daily\s*[:：]\s*(\d{1,2})\s*[:：]\s*(\d{1,2})$/i.exec(m);
    if (!d) continue;
    const hh = Number(d[1]); const mm = Number(d[2]);
    if (hh > 23 || mm > 59) continue;
    return { at: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') };
  }
  return null;
}

// 【Every：15s】→ 每 15 秒（只支持秒）
export function parseEvery(label) {
  const markers = [...String(label || '').matchAll(/【([^】]+)】/g)].map((m) => m[1].trim());
  for (const m of markers) {
    const e = /^Every\s*[:：]\s*(\d+)\s*s$/i.exec(m);
    if (!e) continue;
    const every = Number(e[1]);
    if (!(every > 0)) continue;
    return { every, unit: 'second' };
  }
  return null;
}

// markedOnly=true：只返回带【Timer/Every】标记的工作流（供界面展示用）；
// 否则返回全部（供“别的工作流按名字调用”用——没标记的不显示、也不当定时任务）。
export function readTimerWorkflows(dir, logger = null, { markedOnly = false, language = '' } = {}) {
  const requested = normLang(language) || normLang(getLocale()) || 'zh-CN';
  const langRoot = resolveLangRoot(dir, requested);
  const list = readWorkflowsDir(dir, logger, { language: requested }).map((w) => {
    const label = w.label || w.id || '';
    const { traceId, timerAt } = parseTitleMarkers(label);
    const bundledScripts = [];
    const wfDir = path.join(langRoot, w.id);
    try {
      for (const f of fs.readdirSync(wfDir)) {
        if (!/\.md$/i.test(f) && /\.(js|mjs|cjs)$/i.test(f)) bundledScripts.push(path.join(wfDir, f));
      }
    } catch { /* ignore */ }
    const meta = readWorkflowMeta(wfDir);
    const agent = String(meta.agent || '').trim().replace(/[【】\s]/g, '');
    let groupName = String(meta.groupName || '').trim();
    if (!groupName && bundledScripts.length) {
      try {
        const src = bundledScripts.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
        if (/\/api\/pipeline\/run/.test(src)) groupName = 'pipeline';
      } catch { /* ignore */ }
    }
    return {
      ...w,
      resolvedLanguage: normLang(w.language) || requested,
      traceId, timerAt, bundledScripts, agent, groupName,
      retentionMs: parseRetention(label),
      interval: parseEvery(label), daily: parseDaily(label), weekly: parseWeekly(label), monthly: parseMonthly(label),
    };
  });
  return markedOnly ? list.filter((w) => w.timerAt != null || w.interval || w.daily || w.weekly || w.monthly) : list;
}

export function timerWorkflowTaskId(wf) {
  return 'wft_' + createHash('sha1').update(String((wf && wf.id) || '')).digest('hex').slice(0, 12);
}

// 周期/定时到某天某时工作流 → 调度任务输入（纯函数，便于单测）。无周期/定时标记返回 null。
export function timerWorkflowToTask(wf) {
  if (!wf) return null;
  const isTimer = Number(wf.timerAt) > 0;
  let schedule = null;
  if (wf.interval && wf.interval.every > 0 && wf.interval.unit) {
    schedule = { mode: 'interval', interval: { every: wf.interval.every, unit: wf.interval.unit } };
  } else if (wf.weekly && wf.weekly.at) {
    schedule = { mode: 'daily', daily: { at: wf.weekly.at, weekdays: wf.weekly.weekdays } };
  } else if (wf.monthly && wf.monthly.at) {
    // 调度器无“每月”模式：映射为每天该时刻触发，由提示词判断“仅每月 day 号执行”
    schedule = { mode: 'daily', daily: { at: wf.monthly.at, weekdays: [] } };
  } else if (wf.daily && wf.daily.at) {
    schedule = { mode: 'daily', daily: { at: wf.daily.at, weekdays: [] } };
  } else if (isTimer) {
    // 一次性定时（Timer）：按 timerAt 延迟入队一次；schedule 仅作为任务必填占位
    schedule = { mode: 'interval', interval: { every: 365, unit: 'day' } };
  }
  if (!schedule) return null;
  const prompt = (wf.stages || [])
    .map((s) => (s.prompts || []).join('\n\n'))
    .filter((x) => x && x.trim())
    .join('\n\n');
  if (!prompt.trim()) return null;
  const language = wf.resolvedLanguage || normLang(wf.language) || '';
  const retentionMs = wf.retentionMs || parseRetention(wf.label || wf.id || '');
  return {
    id: timerWorkflowTaskId(wf),
    input: {
      name: wf.label || wf.id || 'timer workflow',
      enabled: true,
      type: 'ai',
      ...(language ? { language } : {}),
      ...(retentionMs ? { retentionMs } : {}),
      ai: { source: 'prompt', prompt, ...(wf.agent ? { agent: wf.agent } : {}) },
      schedule,
      uniqueKey: 'wftimer:' + wf.id,
      ...(wf.traceId ? { traceId: String(wf.traceId) } : {}),
      once: isTimer,
      ...(isTimer ? { timerAt: Number(wf.timerAt) } : {}),
    },
  };
}
