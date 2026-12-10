// 扁平流水线节点间 `→` 箭头的「可点击推进」判定（纯函数，便于单测）。
// 仅「当前运行步骤右侧、下一步尚未打勾」的那个箭头可点：发 WF_NEXT 完成当前步并开始下一步。
export interface AdvanceRunLike {
  status: string;
  currentIndex: number;
  steps?: Array<{ status: string }>;
}

/**
 * @param run 当前会话的运行快照（无运行传 null/undefined）
 * @param stepIndex 箭头左侧节点在 run.steps 中的下标（调用方按 stepId 解析）
 */
export function isAdvanceArrowClickable(run: AdvanceRunLike | null | undefined, stepIndex: number): boolean {
  if (!run) return false;
  if (run.status !== 'running' && run.status !== 'paused') return false;
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex !== run.currentIndex) return false;
  const next = run.steps?.[stepIndex + 1];
  if (!next) return false;                 // 没有下一步
  return next.status !== 'done';           // 下一步尚未打勾
}
