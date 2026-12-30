// 默认工作流改名：旧名与新名视为同一个工作流，避免数据目录残留旧默认工作流导致列表里重复。
export const RENAMED_WORKFLOW_DIRS = {
  '500_\u6587\u6863\u4ed3\u521d\u59cb\u5316\u5de5\u4f5c\u6d41': '500_cmo-\u6587\u6863\u521d\u59cb\u5316',
  '500_Docs_Repo_Initialization_Workflow': '500_CMO_Docs_Initialization',
  '500_\u6587\u6863\u521d\u59cb\u5316': '500_cmo-\u6587\u6863\u521d\u59cb\u5316',
  '500_Docs_Initialization': '500_CMO_Docs_Initialization',
  '200_\u5f00\u53d1\u5de5\u4f5c\u6d41\u3010Every\uff1a15s\u3011': '200_\u5f00\u53d1\u5de5\u4f5c\u6d41\u3010Every\uff1a15s\u3011\u3010Clean\uff1a30m\u3011',
  '200_Development_Workflow\u3010Every\uff1a15s\u3011': '200_Development_Workflow\u3010Every\uff1a15s\u3011\u3010Clean\uff1a30m\u3011',
  '100_\u9700\u6c42\u5de5\u4f5c\u6d41': '100_\u4ea7\u54c1-\u9700\u6c42\u5de5\u4f5c\u6d41',
  '100_Requirements_Flow': '100_Product_Requirements_Flow',
  '250_\u95ee\u9898\u5b9a\u4f4d\u5de5\u4f5c\u6d41': '250_\u5f00\u53d1\u95ee\u9898\u5b9a\u4f4d',
  '250_Issue_Diagnosis': '250_Dev_Issue_Diagnosis',
  '350_\u4ee3\u7801Review\u5de5\u4f5c\u6d41': '350_\u67b6\u6784\u5e08Review\u5de5\u4f5c\u6d41',
  '350_Code_Review_Workflow': '350_Architect_Review_Workflow',
};

export const REMOVED_WORKFLOW_DIRS = [
  '400_\u6587\u6863\u5de5\u4f5c\u6d41',
  '400_Document_Workflow',
  '400_\u5176\u4ed6',
  '400_Other',
];

export const MOVED_DEFAULT_PROMPTS = [
  { from: '000_void\u5e38\u7528\u5de5\u4f5c\u6d41/500_\u8bed\u6cd5\u4fee\u6539.md', to: '000_void\u5e38\u7528\u5de5\u4f5c\u6d41/\u5176\u4ed6/100_\u8bed\u6cd5\u4fee\u6539.md' },
  { from: '000_void_Common/500_Grammar_edit.md', to: '000_void_Common/Other/100_Grammar_edit.md' },
];

export const RENAMED_WORKFLOW_LABELS = {
  '\u6587\u6863\u4ed3\u521d\u59cb\u5316\u5de5\u4f5c\u6d41': 'cmo-\u6587\u6863\u521d\u59cb\u5316',
  'Docs_Repo_Initialization_Workflow': 'CMO_Docs_Initialization',
  '\u6587\u6863\u521d\u59cb\u5316': 'cmo-\u6587\u6863\u521d\u59cb\u5316',
  'Docs_Initialization': 'CMO_Docs_Initialization',
  '\u9700\u6c42\u5de5\u4f5c\u6d41': '\u4ea7\u54c1-\u9700\u6c42\u5de5\u4f5c\u6d41',
  'Requirements_Flow': 'Product_Requirements_Flow',
  '\u95ee\u9898\u5b9a\u4f4d\u5de5\u4f5c\u6d41': '\u5f00\u53d1\u95ee\u9898\u5b9a\u4f4d',
  'Issue_Diagnosis': 'Dev_Issue_Diagnosis',
  '\u4ee3\u7801Review\u5de5\u4f5c\u6d41': '\u67b6\u6784\u5e08Review\u5de5\u4f5c\u6d41',
  'Code_Review_Workflow': 'Architect_Review_Workflow',
};

export function canonicalWorkflowLabel(label) {
  const s = String(label || '').trim();
  return RENAMED_WORKFLOW_LABELS[s] || s;
}
