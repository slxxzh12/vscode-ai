// 工作流第一步注入的「分步确认」约定文案走 i18n（共享词条 workflow.stepGuard，中英双语，按当前服务语言取）。
// 纯文本提示词，发给终端里任意 agent（opencode / claude code / 其他），不绑定具体工具。
import { t } from './i18n.js';

export function stepGuard() {
  return t('workflow.stepGuard');
}

// 仅对「第一步 + 提示词型」步骤前置约定；命令型步骤与后续步骤原样返回。
export function applyStepGuard(text, index, type) {
  if (index !== 0 || type === 'cmd') return text;
  return `${stepGuard()}\n\n${text}`;
}
