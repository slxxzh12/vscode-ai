// 工作流启动时对第一步注入的「分步确认」约定。
// 纯文本提示词，发给终端里任意 agent（opencode / claude code / 其他），不绑定具体工具。
export const STEP_GUARD =
  '【全局执行约定·必须遵守】本工作流逐步执行：每步开始前先确认该步所需输入已存在，缺输入就停下等用户提供，禁止未获输入自行推进；每步产出后先自检确认没问题再进入下一步；遇歧义或需定方向时停下，一次只问一个问题，不要一次把后续步骤全跑完。';

// 仅对「第一步 + 提示词型」步骤前置约定；命令型步骤与后续步骤原样返回。
export function applyStepGuard(text, index, type) {
  if (index !== 0 || type === 'cmd') return text;
  return `${STEP_GUARD}\n\n${text}`;
}
