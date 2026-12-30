import fs from 'node:fs';
import path from 'node:path';

// 聊天留存上限：群主存全量（权威），成员只留本地缓存
const CHAT_HUB_CAP = 20000;
const CHAT_MEMBER_CAP = 500;

export function defaultData() {
  return {
    identity: null,      // { machineId, username, host, port, publicKey, privateKey }
    groups: [],          // 多个群组 { id, name, createdAt, hubId, members:[profile] }
    skillsInbox: [],     // { id, kind:'skill'|'file', fromId, groupId|null, skillName|null, fileName|null, hash, size, zipPath, status, receivedAt }
    groupSkills: [],     // { groupId, skillName, hash, distributedBy, installed }
    outbox: [],          // 我发出的传输记录 { id, kind, groupId, skillName|null, fileName|null, size, hash, createdAt }
    tool: null,          // 我的开发工具：{ agentId: '<agent id>' | 'custom', customRoot }
    chatSeq: 0,          // 本机全局单调消息序号
    chatMessages: [],    // { id, groupId, kind, fromId, text, toId, meta, ts, seq }
    pendingCmds: [],     // { id(reqId), groupId, fromId, text, receivedAt }
    workflowTasks: [],   // master 发布的工作流任务 { id, groupId, name, hash, size, zipName, workflowIds, workflows, createdAt, targets }
    workflowRuns: {},    // 本机执行标签 { taskId: { taskId, groupId, hubId, status, workflowIds, startedAt, finishedAt, error, jobs } }
    workflowAutoRun: false, // 成员侧是否自动接收并执行 Master 发来的工作流（默认关闭，需用户显式勾选）
    workflowRejected: [],  // 成员侧拒绝执行的工作流任务 ID（不再提醒/领取）
    workflowPrompted: [],  // 成员侧已弹过提示的工作流任务 ID（避免重复提醒）
    hubTokens: {},      // 入群时保存的访问令牌 { [groupId]: token }，Server 换 IP/端口后可直接重连
    joinIdentities: {}, // 入群时记住邀请码里的身份 { [groupId]: { employeeId, username, name, masterUrl, updatedAt } }
    memberHeartbeats: {}, // Server 侧记录的成员最近心跳时间 { [machineId]: ts }
  };
}

export class CollabStore {
  constructor({ file, logger = console }) {
    this.file = file;
    this.log = logger;
    this.data = this._load();
  }
  _load() {
    if (fs.existsSync(this.file)) {
      try {
        const data = { ...defaultData(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
        if (!Array.isArray(data.groups)) data.groups = [];
        if (!data.groups.length && data.group) {
          const g = data.group;
          if (g.id === 'shared' && g.hubId) g.id = g.hubId;
          data.groups = [g];
        }
        delete data.group;
        // 旧结构群组（ownerId/role，无 hubId）迁移：补 hubId，去掉废弃字段
        for (const g of data.groups) {
          if (!g || typeof g !== 'object') continue;
          if (!g.hubId && g.ownerId) g.hubId = g.ownerId;
          delete g.ownerId;
          for (const m of g.members || []) if (m && typeof m === 'object') delete m.role;
        }
        // 旧结构 tool.kind → tool.agentId（幂等）
        if (data.tool && typeof data.tool === 'object' && data.tool.agentId === undefined && data.tool.kind !== undefined) {
          data.tool = { agentId: data.tool.kind, customRoot: data.tool.customRoot || null };
        }
        return data;
      } catch (e) { this.log?.warn?.('store corrupt, reset', e.message); }
    }
    return defaultData();
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  // ---- 群组（多个并存）----
  listGroups() { return this.data.groups; }
  getGroup(id) { return id ? this.findGroup(id) : (this.data.groups[0] || null); }
  findGroup(id) { return this.data.groups.find((g) => g.id === id) || null; }
  ownedGroup(machineId) { return this.data.groups.find((g) => g.hubId === machineId) || null; }
  ensureGroup({ name, hubId, self }) {
    const existing = this.ownedGroup(hubId);
    if (existing) return existing;
    const g = { id: hubId, name, createdAt: Date.now(), hubId, announcement: '', members: [{ ...self }] };
    this.data.groups.push(g);
    this.save();
    return g;
  }
  upsertGroup(group) {
    const i = this.data.groups.findIndex((g) => g.id === group.id);
    const next = { announcement: '', ...group };
    if (i >= 0) this.data.groups[i] = next; else this.data.groups.push(next);
    this.save();
    return next;
  }
  setGroup(group) { return this.upsertGroup(group); }
  saveGroup(group) { return this.upsertGroup(group); }
  addGroupMember(groupId, profile) {
    const g = this.findGroup(groupId);
    if (!g) return null;
    if (!g.members.find((m) => m.machineId === profile.machineId)) g.members.push({ ...profile });
    this.save();
    return g;
  }
  removeGroup(id) {
    const key = String(id || '');
    const i = this.data.groups.findIndex((g) => g && g.id === key);
    if (i < 0) return false;
    this.data.groups.splice(i, 1);
    if (this.data.hubTokens && typeof this.data.hubTokens === 'object') delete this.data.hubTokens[key];
    if (this.data.joinIdentities && typeof this.data.joinIdentities === 'object') delete this.data.joinIdentities[key];
    this.save();
    return true;
  }
  setHubToken(groupId, token) {
    const key = String(groupId || '');
    if (!key) return;
    if (!this.data.hubTokens || typeof this.data.hubTokens !== 'object') this.data.hubTokens = {};
    this.data.hubTokens[key] = String(token || '');
    this.save();
  }
  getHubToken(groupId) {
    const key = String(groupId || '');
    if (!key) return '';
    const map = this.data.hubTokens && typeof this.data.hubTokens === 'object' ? this.data.hubTokens : {};
    return String(map[key] || '');
  }
  setJoinIdentity(groupId, info = {}) {
    const key = String(groupId || '');
    if (!key) return null;
    if (!this.data.joinIdentities || typeof this.data.joinIdentities !== 'object') this.data.joinIdentities = {};
    const prev = this.data.joinIdentities[key] && typeof this.data.joinIdentities[key] === 'object' ? this.data.joinIdentities[key] : {};
    const next = {
      ...prev,
      ...(info.employeeId !== undefined ? { employeeId: String(info.employeeId || '').trim() } : {}),
      ...(info.username !== undefined ? { username: String(info.username || '').trim() } : {}),
      ...(info.name !== undefined ? { name: String(info.name || '').trim() } : {}),
      ...(info.masterUrl !== undefined ? { masterUrl: String(info.masterUrl || '').trim() } : {}),
      updatedAt: Date.now(),
    };
    this.data.joinIdentities[key] = next;
    this.save();
    return { ...next };
  }
  getJoinIdentity(groupId) {
    const key = String(groupId || '');
    if (!key) return null;
    const map = this.data.joinIdentities && typeof this.data.joinIdentities === 'object' ? this.data.joinIdentities : {};
    const v = map[key];
    return v && typeof v === 'object' ? { ...v } : null;
  }
  latestJoinIdentity() {
    const map = this.data.joinIdentities && typeof this.data.joinIdentities === 'object' ? this.data.joinIdentities : {};
    let best = null;
    for (const v of Object.values(map)) {
      if (!v || typeof v !== 'object') continue;
      if (!best || Number(v.updatedAt) > Number(best.updatedAt)) best = v;
    }
    return best ? { ...best } : null;
  }
  listJoinIdentities() {
    const map = this.data.joinIdentities && typeof this.data.joinIdentities === 'object' ? this.data.joinIdentities : {};
    return Object.values(map).filter((v) => v && typeof v === 'object').map((v) => ({ ...v }));
  }
  removeGroupMembers(groupId, machineIds) {
    const g = this.findGroup(groupId);
    if (!g) return null;
    const drop = new Set((Array.isArray(machineIds) ? machineIds : [machineIds])
      .map((x) => String(x || '')).filter(Boolean));
    g.members = (g.members || []).filter((m) => !drop.has(String(m && m.machineId)));
    this.removeMemberHeartbeats([...drop]);
    this.save();
    return g;
  }
  setMemberHeartbeat(machineId, at = Date.now()) {
    const id = String(machineId || '');
    if (!id) return 0;
    if (!this.data.memberHeartbeats || typeof this.data.memberHeartbeats !== 'object') this.data.memberHeartbeats = {};
    this.data.memberHeartbeats[id] = Number(at) || Date.now();
    this.save();
    return this.data.memberHeartbeats[id];
  }
  listMemberHeartbeats() {
    const map = this.data.memberHeartbeats;
    return map && typeof map === 'object' ? { ...map } : {};
  }
  removeMemberHeartbeats(machineIds) {
    if (!this.data.memberHeartbeats || typeof this.data.memberHeartbeats !== 'object') return;
    for (const id of (Array.isArray(machineIds) ? machineIds : [machineIds])) {
      const key = String(id || '');
      if (key) delete this.data.memberHeartbeats[key];
    }
  }

  // inbox
  listInbox() { return this.data.skillsInbox; }
  findInbox(id) { return this.data.skillsInbox.find((x) => x.id === id) || null; }
  addInbox(item) { this.data.skillsInbox.push(item); this.save(); return item; }
  setInboxStatus(id, status) {
    const it = this.findInbox(id);
    if (it) { it.status = status; this.save(); }
    return it;
  }
  removeInbox(id) { this.data.skillsInbox = this.data.skillsInbox.filter((x) => x.id !== id); this.save(); }

  // outbox（我发出的传输记录）
  listOutbox() { return this.data.outbox; }
  addOutbox(rec) {
    this.data.outbox.unshift(rec);
    const cap = 200;
    if (this.data.outbox.length > cap) this.data.outbox.length = cap;
    this.save();
    return rec;
  }
  removeOutbox(id) { this.data.outbox = this.data.outbox.filter((x) => x.id !== id); this.save(); }

  // 我的开发工具（未选择返回 null，由 engine 兜底默认 agent）
  getTool() { return this.data.tool || null; }
  setTool(tool) { this.data.tool = { agentId: 'opencode', customRoot: null, ...tool }; this.save(); return this.data.tool; }

  // group skills
  listGroupSkills(groupId = null) {
    if (groupId == null) return this.data.groupSkills;
    return this.data.groupSkills.filter((g) => g.groupId === groupId);
  }
  findGroupSkill(groupId, skillName) {
    return this.data.groupSkills.find((g) => g.groupId === groupId && g.skillName === skillName) || null;
  }
  upsertGroupSkill(gs) {
    const i = this.data.groupSkills.findIndex((g) => g.groupId === gs.groupId && g.skillName === gs.skillName);
    if (i >= 0) this.data.groupSkills[i] = gs; else this.data.groupSkills.push(gs);
    this.save();
    return gs;
  }

  // ---- chat ----
  nextChatSeq() { this.data.chatSeq += 1; this.save(); return this.data.chatSeq; }
  addChatMessage(msg) {
    // 幂等：同一条消息（同 id）重复送达时不再入库，避免重复显示
    if (msg && msg.id) {
      const dup = this.data.chatMessages.find((x) => x.id === msg.id);
      if (dup) return dup;
    }
    const seq = msg.seq ?? this.data.chatSeq + 1;
    if (msg.seq == null) { this.data.chatSeq = seq; }
    const m = { id: msg.id, groupId: msg.groupId, kind: msg.kind, fromId: msg.fromId,
      text: msg.text, toId: msg.toId ?? null, meta: msg.meta ?? null, ts: msg.ts, seq };
    this.data.chatMessages.push(m);
    const cap = this._chatCap(m.groupId);
    const same = this.data.chatMessages.filter((x) => x.groupId === m.groupId);
    while (same.length > cap) {
      const first = same.shift();
      this.data.chatMessages = this.data.chatMessages.filter((x) => x !== first);
    }
    this.save();
    return m;
  }
  // 群主（hub）是聊天数据的唯一权威存储：本机为群主时保留全量；其它成员只留本地缓存
  _chatCap(groupId) {
    const g = this.findGroup(groupId);
    const self = this.data.identity && this.data.identity.machineId;
    return (g && self && g.hubId === self) ? CHAT_HUB_CAP : CHAT_MEMBER_CAP;
  }
  listChatMessages(groupId, { afterSeq = 0, limit = 500 } = {}) {
    return this.data.chatMessages
      .filter((m) => m.groupId === groupId && m.seq > afterSeq)
      .sort((a, b) => a.seq - b.seq)
      .slice(-limit);
  }
  lastSeqOf(groupId) {
    const arr = this.data.chatMessages.filter((m) => m.groupId === groupId);
    if (!arr.length) return 0;
    return Math.max(...arr.map((m) => m.seq));
  }

  // ---- workflow publish tasks（master 侧）----
  listWorkflowTasks() { return Array.isArray(this.data.workflowTasks) ? this.data.workflowTasks : []; }
  findWorkflowTask(id) { return this.listWorkflowTasks().find((t) => t && t.id === id) || null; }
  addWorkflowTask(task) {
    if (!Array.isArray(this.data.workflowTasks)) this.data.workflowTasks = [];
    this.data.workflowTasks.unshift(task);
    if (this.data.workflowTasks.length > 100) this.data.workflowTasks.length = 100;
    this.save();
    return task;
  }
  deleteWorkflowTask(id) {
    const key = String(id || '');
    const list = this.listWorkflowTasks();
    const i = list.findIndex((t) => t && t.id === key);
    if (i < 0) return null;
    const [removed] = list.splice(i, 1);
    this.save();
    return removed;
  }
  saveWorkflowTasks() { this.save(); }
  setWorkflowTasks(list) {
    this.data.workflowTasks = Array.isArray(list) ? list : [];
    this.save();
    return this.data.workflowTasks;
  }

  // ---- workflow local run tags（各机器本机执行标记）----
  getWorkflowRun(id) {
    const runs = this.data.workflowRuns && typeof this.data.workflowRuns === 'object' ? this.data.workflowRuns : {};
    return runs[String(id)] || null;
  }
  setWorkflowRun(id, rec) {
    if (!this.data.workflowRuns || typeof this.data.workflowRuns !== 'object') this.data.workflowRuns = {};
    this.data.workflowRuns[String(id)] = rec;
    const keys = Object.keys(this.data.workflowRuns);
    if (keys.length > 200) {
      for (const k of keys.slice(0, keys.length - 200)) delete this.data.workflowRuns[k];
    }
    this.save();
    return rec;
  }
  deleteWorkflowRun(id) {
    const runs = this.data.workflowRuns && typeof this.data.workflowRuns === 'object' ? this.data.workflowRuns : null;
    if (!runs || !Object.prototype.hasOwnProperty.call(runs, String(id))) return false;
    delete runs[String(id)];
    this.save();
    return true;
  }

  getWorkflowAutoRun() { return this.data.workflowAutoRun === true; }
  setWorkflowAutoRun(enabled) { this.data.workflowAutoRun = enabled === true; this.save(); return this.data.workflowAutoRun; }

  listWorkflowRejected() { return Array.isArray(this.data.workflowRejected) ? this.data.workflowRejected : []; }
  isWorkflowRejected(id) { return this.listWorkflowRejected().includes(String(id || '')); }
  addWorkflowRejected(id) {
    const key = String(id || '');
    if (!key) return false;
    if (!Array.isArray(this.data.workflowRejected)) this.data.workflowRejected = [];
    if (!this.data.workflowRejected.includes(key)) this.data.workflowRejected.push(key);
    if (this.data.workflowRejected.length > 500) this.data.workflowRejected.splice(0, this.data.workflowRejected.length - 500);
    this.save();
    return true;
  }
  listWorkflowPrompted() { return Array.isArray(this.data.workflowPrompted) ? this.data.workflowPrompted : []; }
  markWorkflowPrompted(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x || '')).filter(Boolean);
    if (!list.length) return [];
    if (!Array.isArray(this.data.workflowPrompted)) this.data.workflowPrompted = [];
    const set = new Set(this.data.workflowPrompted);
    for (const id of list) set.add(id);
    this.data.workflowPrompted = [...set].slice(-500);
    this.save();
    return this.data.workflowPrompted;
  }

  // ---- pending cmds ----
  listPendingCmds() { return this.data.pendingCmds; }
  findPendingCmd(id) { return this.data.pendingCmds.find((c) => c.id === id) || null; }
  addPendingCmd(cmd) { if (!this.findPendingCmd(cmd.id)) this.data.pendingCmds.push(cmd); this.save(); return cmd; }
  removePendingCmd(id) { this.data.pendingCmds = this.data.pendingCmds.filter((c) => c.id !== id); this.save(); }
}
