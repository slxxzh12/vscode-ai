import { describe, it, expect } from 'vitest';
import { promptStepId } from '@devflow/shared/workflow-group';
import { stepStatusMapFromJobState, workflowPathParamMatches, workflowStepIds } from './workflowJobState';

const wf = {
  stages: [
    { id: '100_a.md', prompts: ['a'] },
    { id: '200_b.md', prompts: ['b'] },
    { id: '300_c.md', prompts: ['c'] },
  ],
};

describe('workflowPathParamMatches', () => {
  it('工作流深链的 workflowSession 既可是 devflow 会话 ID，也可是外部 agent 会话 ID', () => {
    expect(workflowPathParamMatches('s_1', 's_1', [])).toBe(true);
    expect(workflowPathParamMatches('ses_abc', 's_1', ['ses_abc'])).toBe(true);
    expect(workflowPathParamMatches('ses_other', 's_1', ['ses_abc'])).toBe(false);
  });
  it('空参数或尚未激活会话时先放行，避免首屏丢工作流路径', () => {
    expect(workflowPathParamMatches('', 's_1', [])).toBe(true);
    expect(workflowPathParamMatches('ses_abc', '', [])).toBe(true);
  });
});

describe('stepStatusMapFromJobState', () => {
  it('按展开后的步骤顺序映射完成/失败/运行中状态', () => {
    expect(workflowStepIds(wf)).toEqual([
      promptStepId('100_a.md', 0),
      promptStepId('200_b.md', 0),
      promptStepId('300_c.md', 0),
    ]);
    const done = stepStatusMapFromJobState(wf, { workflowId: 'wf', status: 'done', completedThrough: 2 });
    expect([...done.values()]).toEqual(['done', 'done', 'done']);
    const failed = stepStatusMapFromJobState(wf, { workflowId: 'wf', status: 'failed', completedThrough: 0, failedIndex: 1 });
    expect([...failed.values()]).toEqual(['done', 'error']);
    const running = stepStatusMapFromJobState(wf, { workflowId: 'wf', status: 'running', completedThrough: 0, currentIndex: 1 });
    expect([...running.values()]).toEqual(['done', 'running']);
  });

  it('无任务状态时返回空映射', () => {
    expect(stepStatusMapFromJobState(wf, null).size).toBe(0);
  });
});
