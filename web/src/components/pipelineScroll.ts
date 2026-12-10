// 计算把某个节点居中显示所需的横向滚动量（并 clamp 到合法范围）。
// 由 TerminalView 在「工作流执行推进」时使用；抽成纯函数便于单测。
export function pipelineScrollTarget(
  offsetLeft: number,
  clientWidth: number,
  nodeWidth: number,
  scrollWidth: number,
): number {
  const max = Math.max(0, scrollWidth - clientWidth);
  if (max <= 0) return 0;
  const centered = offsetLeft - (clientWidth - nodeWidth) / 2;
  if (!Number.isFinite(centered)) return 0;
  return Math.min(max, Math.max(0, centered));
}
