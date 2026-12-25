// 协作子系统独立常量（勿并入 shared/index.js）
export const CollabS2C = Object.freeze({
  COLLAB_INBOX: 'collab-inbox',
  COLLAB_SYNCED: 'collab-synced',
  COLLAB_CHAT: 'collab-chat',
  COLLAB_CMD_PENDING: 'collab-cmd-pending',
  COLLAB_TASKS: 'collab-tasks',
  COLLAB_HEARTBEAT: 'collab-heartbeat',
  COLLAB_WORKFLOW_AUTORUN: 'collab-workflow-autorun',
  COLLAB_WORKFLOW_PROMPT: 'collab-workflow-prompt',
});
export const CollabPeer = Object.freeze({
  GROUP_JOIN: 'group-join',
  MEMBER_SYNC: 'member-sync',
  MEMBER_INFO: 'member-info',
  SKILL_PUSH: 'skill-push',
  FILE_PUSH: 'file-push',
  PULL_SYNC: 'pull-sync',
  CHAT_SEND: 'chat-send',
  CMD_REQ: 'cmd-req',
  CMD_CONFIRM: 'cmd-confirm',
  CMD_RESULT: 'cmd-result',
  CHAT_PULL: 'chat-pull',
  PULL_DOWNLOADS: 'pull-downloads',
  UPDATE_CHECK: 'update-check',
  LIST_DOWNLOADS: 'list-downloads',
  PKG_UPLOAD: 'pkg-upload',
  USAGE_PULL: 'usage-pull',
  QUEUE_CONFIG: 'queue-config',
  WORKFLOW_PULL: 'workflow-pull',
  WORKFLOW_REPORT: 'workflow-report',
  MEMBER_HEARTBEAT: 'member-heartbeat',
  GROUP_LEAVE: 'group-leave',
});
// 成员心跳：随机 3-5 分钟上报一次（保持与 Server 的连接与在线状态）；超过 11 分钟未收到视为离线
export const COLLAB_HEARTBEAT_MIN_MS = 3 * 60 * 1000;
export const COLLAB_HEARTBEAT_MAX_MS = 5 * 60 * 1000;
export const COLLAB_HEARTBEAT_TIMEOUT_MS = 11 * 60 * 1000;
