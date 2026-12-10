// 工作流完成标记识别（纯函数）。
// 背景：TUI/ANSI 着色、换行、尾部输出会让「未被打断的连续原文」漏判，这里做健壮化。
// 安全底线：归一化只去 ANSI 与段间空白/换行，不删除引号/逗号/顿号等标点，
// 因此指令回显（"DF_DONE:"、"<runId>"、":<idx>"）不会拼成连续 token，不会抢跑。

export const BUF_MAX = 4096;          // 每步滚动缓冲保留的尾部字符数
export const STALL_LOG_EVERY = 50;    // 未命中标记时，每积累 N 个 chunk 打一条 debug

// 常见 ANSI 转义：CSI（颜色/光标等）、OSC（含 BEL 或 ST 结束）、其余两字符转义。
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

/** 去掉 ANSI 转义序列，仅保留可见文本与换行/空白。 */
export function stripAnsi(input) {
  return String(input ?? '').replace(ANSI_RE, '');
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

/** AI（prompt）步：剥离 ANSI 后，在滚动缓冲里按段间空白容忍的正则匹配。 */
export function matchDoneToken(buffer, token) {
  if (!token) return false;
  const clean = stripAnsi(buffer);
  // 廉价门放在去 ANSI 之后：ANSI 可能插在 D/F 之间，原始缓冲的 includes 会漏
  if (!clean.includes('DF_DONE')) return false;
  return buildTokenRegex(token).test(clean);
}

/** cmd 步：OSC 标记本身就是结束信号，不剥离 ANSI，直接在原始滚动缓冲里匹配。 */
export function matchCmdMarker(buffer, marker) {
  if (!marker) return false;
  const buf = String(buffer ?? '');
  if (!buf.includes('dfdone')) return false;
  return buf.includes(String(marker));
}
