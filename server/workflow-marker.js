// 工作流完成标记识别（纯函数）。
// 背景：TUI/ANSI 着色、换行、尾部输出会让「未被打断的连续原文」漏判，这里做健壮化。
// 安全底线：归一化只去 ANSI 与段间空白/换行，不删除引号/逗号/顿号等标点，
// 因此指令回显（"DF_DONE:"、"<runId>"、":<idx>"）不会拼成连续 token，不会抢跑。

export const BUF_MAX = 16384;         // 每步滚动缓冲保留的尾部字符数（TUI 全屏重绘/多帧拼接需要更大窗口）
export const STALL_LOG_EVERY = 50;    // 未命中标记时，每积累 N 个 chunk 打一条 debug

// 常见 ANSI 转义：CSI（颜色/光标等）、OSC（含 BEL 或 ST 结束）、其余两字符转义。
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

// TUI 进度条/边框/旋转指示器等装饰字符：会与模型流式输出交错出现在 PTY 原始流里，
// 把完成标记拆开（如 DF_DONE⬝⬝⬝:id:0），匹配前需先剔除。
const TUI_NOISE_RE = /[\u2500-\u257F\u2580-\u259F\u25A0-\u25FF\u2800-\u28FF\u2B1D]/g;

/** 去掉 ANSI 转义序列，仅保留可见文本与换行/空白。 */
export function stripAnsi(input) {
  return String(input ?? '').replace(ANSI_RE, '');
}

/** 去掉 TUI 装饰字符（边框/进度条/旋转指示器等），不影响正常标点与引号。 */
export function stripTuiNoise(input) {
  return String(input ?? '').replace(TUI_NOISE_RE, '');
}

/**
 * 追加 chunk 并保留最近 max 个字符（滚动缓冲）。
 * 截断时若切点落在代理对中间，回退一位，避免产生半个字符。
 */
export function appendBuffer(buf, chunk, max = BUF_MAX) {
  const next = String(buf ?? '') + String(chunk ?? '');
  if (next.length <= max) return next;
  let start = next.length - max;
  const code = next.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start -= 1;   // 低代理 → 回退到高代理前一位
  return next.slice(start);
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把连续 token（形如 `DF_DONE:<runId>:<idx>`）转成「段间允许空白/换行」的正则。
 * 三段：`DF_DONE:` / `<runId>` / `:<idx>`；仅在两个段边界放 `\s*`，段内字符保持精确。
 */
export function buildTokenRegex(token) {
  const raw = String(token ?? '');
  const parts = raw.split(':');
  if (parts.length === 3 && parts[0] === 'DF_DONE') {
    return new RegExp(`${escapeRegExp(parts[0])}:\\s*${escapeRegExp(parts[1])}\\s*:${escapeRegExp(parts[2])}`);
  }
  // 非预期格式：按整串精确匹配，保证不误伤
  return new RegExp(escapeRegExp(raw));
}

function charWidth(ch) {
  const cp = ch.codePointAt(0);
  if (cp === 0) return 0;
  if (cp < 32 || cp === 0x7f) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfeff) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x3000 && cp <= 0x303f)
  ) return 2;
  return 1;
}

/**
 * 轻量 ANSI 屏幕重建：TUI（opencode/nga）用绝对光标定位分帧渲染，流式输出完成标记时
 * 标记会被拆成多段（如先写 `DF_DONE:grp`，中间穿插状态栏刷新，再在下一列写 `_xxx:0`）。
 * 仅按原始流剥离 ANSI 会把状态栏文字插进标记中间导致漏判；这里按光标位置把可见字符
 * 落回行缓冲，再从重建后的屏幕文本里匹配。
 */
export function renderScreenText(raw) {
  const rows = new Map();
  let row = 0;
  let col = 0;
  const put = (ch, width) => {
    let line = rows.get(row);
    if (!line) { line = []; rows.set(row, line); }
    if (width === 0) return;
    while (line.length < col) line.push(' ');
    line[col] = ch;
    if (width === 2) line[col + 1] = '';
    col += width;
  };
  const s = String(raw ?? '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\x1b') {
      const next = s[i + 1];
      if (next === '[') {
        let j = i + 2;
        while (j < s.length && !/[0-9;?<=>!]/.test(s[j])) j += 1;
        let k = j;
        while (k < s.length && /[0-9;?<=>!]/.test(s[k])) k += 1;
        const params = s.slice(j, k);
        const fin = s[k];
        i = k;
        if (fin === 'H' || fin === 'f') {
          const [r, c] = params.split(';').map((x) => parseInt(x, 10));
          row = (Number.isFinite(r) && r > 0 ? r - 1 : 0);
          col = (Number.isFinite(c) && c > 0 ? c - 1 : 0);
        } else if (fin === 'A') row = Math.max(0, row - (parseInt(params, 10) || 1));
        else if (fin === 'B') row += (parseInt(params, 10) || 1);
        else if (fin === 'C') col += (parseInt(params, 10) || 1);
        else if (fin === 'D') col = Math.max(0, col - (parseInt(params, 10) || 1));
        else if (fin === 'G') col = Math.max(0, (parseInt(params, 10) || 1) - 1);
        else if (fin === 'd') row = Math.max(0, (parseInt(params, 10) || 1) - 1);
        else if (fin === 'K') {
          const line = rows.get(row);
          if (line) {
            const mode = parseInt(params, 10) || 0;
            if (mode === 0) line.length = Math.min(line.length, col);
            else if (mode === 1) for (let c = 0; c <= col && c < line.length; c += 1) line[c] = ' ';
            else { rows.set(row, []); }
          }
        } else if (fin === 'J') {
          const mode = parseInt(params, 10) || 0;
          if (mode === 2 || mode === 3) rows.clear();
        }
        continue;
      }
      if (next === ']') {
        let j = i + 2;
        while (j < s.length) {
          if (s[j] === '\x07') { j += 1; break; }
          if (s[j] === '\x1b' && s[j + 1] === '\\') { j += 2; break; }
          j += 1;
        }
        i = j - 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === '\r') { col = 0; continue; }
    if (ch === '\n') { row += 1; continue; }
    if (ch === '\b') { col = Math.max(0, col - 1); continue; }
    if (ch === '\t') { col = (Math.floor(col / 8) + 1) * 8; continue; }
    const cp = s.codePointAt(i);
    const str = String.fromCodePoint(cp);
    const w = charWidth(str);
    if (w === 0) {
      if (cp >= 0x20 && cp !== 0x7f) put(str, 0);
      continue;
    }
    put(str, w);
    if (cp > 0xffff) i += 1;
  }
  const keys = [...rows.keys()].sort((a, b) => a - b);
  const lines = [];
  for (const k of keys) {
    const line = rows.get(k);
    lines.push(line.map((c) => (c === undefined ? ' ' : c)).join(''));
  }
  return lines.join('\n');
}

/** AI（prompt）步：剥离 ANSI/TUI 装饰后匹配；漏判时按屏幕重建后的文本再匹配。 */
export function matchDoneToken(buffer, token) {
  if (!token) return false;
  const raw = String(buffer ?? '');
  const clean = stripTuiNoise(stripAnsi(raw));
  // 廉价门放在规范化之后：ANSI/TUI 装饰字符可能插在 D/F 之间，原始缓冲的 includes 会漏
  if (!raw.includes('DF_DONE') && !clean.includes('DF_DONE')) return false;
  const re = buildTokenRegex(token);
  if (re.test(clean)) return true;
  const screen = renderScreenText(raw);
  if (!screen.includes('DF_DONE')) return false;
  return re.test(screen);
}

/** cmd 步：OSC 标记本身就是结束信号，不剥离 ANSI，直接在原始滚动缓冲里匹配。 */
export function matchCmdMarker(buffer, marker) {
  if (!marker) return false;
  const buf = String(buffer ?? '');
  if (!buf.includes('dfdone')) return false;
  return buf.includes(String(marker));
}
