// 默认工作流改名：旧名与新名视为同一个工作流，避免数据目录残留旧默认工作流导致列表里重复。
export const RENAMED_WORKFLOW_DIRS = {
  '500_文档仓初始化工作流': '500_文档初始化',
  '500_Docs_Repo_Initialization_Workflow': '500_Docs_Initialization',
};

export const RENAMED_WORKFLOW_LABELS = {
  '文档仓初始化工作流': '文档初始化',
  'Docs_Repo_Initialization_Workflow': 'Docs_Initialization',
};

export function canonicalWorkflowLabel(label) {
  const s = String(label || '').trim();
  return RENAMED_WORKFLOW_LABELS[s] || s;
}
