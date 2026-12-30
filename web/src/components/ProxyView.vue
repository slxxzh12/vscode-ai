<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch, computed } from 'vue';
import { useLlm, type LlmStatus, type LlmToken } from '../useLlm';
import { useAuth, type AuthUser } from '../auth/useAuth';
import { fmtTime } from '../collaboration/usagePeers';
import ModelSetupCard from './ModelSetupCard.vue';
import AuthSettingsHint from '../auth/AuthSettingsHint.vue';
import { t } from '../i18n';
import { requestToolTab } from '../uiIntents';
import { usePostmanWorkbench } from '../tools/postman/usePostmanWorkbench';
import { pickDefaultModel } from '@devflow/shared/llm-presets';

const api = useLlm();
const authApi = useAuth();
const st = ref<LlmStatus | null>(null);
const tokens = ref<LlmToken[]>([]);
const authUsers = ref<AuthUser[]>([]);
const err = ref('');
const expanded = ref<string | null>(null);
const rowKeys = ref<string[]>([]);
const allModelKeys = () => (st.value?.providers || []).flatMap((p) => p.models.map((m) => `${p.id}::${m}`));
const applyMsg = ref('');
const userTokenMap = computed(() => {
  const m = new Map<string, LlmToken>();
  for (const tk of tokens.value) if (tk.employeeId && !m.has(tk.employeeId)) m.set(tk.employeeId, tk);
  return m;
});
interface UserRow { user: AuthUser; token: LlmToken | null }
const userRows = computed<UserRow[]>(() => authUsers.value.map((u) => ({ user: u, token: userTokenMap.value.get(u.employeeId) || null })));

const postman = usePostmanWorkbench();
const postmanRunningKey = ref('');
async function runInPostman(command: string, key: string) {
  if (!command || postman.busy.value) return;
  postmanRunningKey.value = key;
  postman.clear();
  postman.curlCmd.value = command;
  requestToolTab('postman');
  try { await postman.runCurlCmd(); } catch { /* msg 已写入 Postman 工具 */ }
  finally { postmanRunningKey.value = ''; }
}
const copiedExampleKey = ref('');
let exampleTimer: ReturnType<typeof setTimeout> | null = null;
async function copyExample(text: string, key: string) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copiedExampleKey.value = key;
    if (exampleTimer) clearTimeout(exampleTimer);
    exampleTimer = setTimeout(() => { copiedExampleKey.value = ''; }, 1500);
  } catch { /* ignore */ }
}

async function loadAuthTokens() {
  const out: LlmToken[] = [];
  const res = await authApi.list();
  authUsers.value = Array.isArray(res.users) ? res.users : [];
  for (const u of authUsers.value) {
    if (!u.hasToken) continue;
    try {
      const tr = await authApi.tokens(u.id);
      for (const tk of tr.tokens || []) {
        if (tk.revoked) continue;
        out.push({ id: tk.id, employeeId: tk.employeeId, jwt: tk.jwt, iat: tk.iat, exp: tk.exp, jti: tk.jti, revoked: tk.revoked, lastUsedAt: tk.lastUsedAt, uses: tk.uses });
      }
    } catch { /* ignore per-user token fetch failure */ }
  }
  tokens.value = out;
}

async function refresh() {
  try {
    st.value = await api.status();
    if (!st.value.enabled) {
      try { await api.setEnabled(true); st.value.enabled = true; } catch { /* ignore */ }
    }
    const valid = new Set(allModelKeys());
    rowKeys.value = rowKeys.value.filter((k) => valid.has(k));
    await loadAuthTokens();
  } catch (e: any) {
    err.value = t('llm.failed', { msg: e?.message || e });
  }
}
function isUserExpired(u: AuthUser): boolean {
  return Number(u.exp) > 0 && Date.now() >= Number(u.exp) * 1000;
}
function userOnline(u: AuthUser): boolean { return !!u.online; }
function userOnlineTitle(u: AuthUser): string {
  const state = userOnline(u) ? t('auth.online') : t('auth.offline');
  return u.lastSeenAt ? `${state} · ${fmtTime(u.lastSeenAt)}` : state;
}
function userAddr(u: AuthUser): string {
  const host = String(u.host || '').trim();
  const port = Number(u.port) || 0;
  if (!host) return '';
  if (!port) return host;
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${h}:${port}`;
}
let tokenTimer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void refresh();
  tokenTimer = setInterval(() => { void loadAuthTokens(); }, 15000);
});
onBeforeUnmount(() => {
  if (tokenTimer) { clearInterval(tokenTimer); tokenTimer = null; }
  if (exampleTimer) clearTimeout(exampleTimer);
});

async function run(fn: () => Promise<unknown>) {
  err.value = '';
  try { await fn(); await refresh(); } catch (e: any) { err.value = t('llm.failed', { msg: e?.message || e }); }
}
function selectedProviders() {
  const out: { id: string; models: string[] }[] = [];
  for (const p of st.value?.providers || []) {
    if (!p.models.length) continue;
    const models = p.models.filter((m) => rowKeys.value.includes(`${p.id}::${m}`));
    if (models.length) out.push({ id: p.id, models });
  }
  return out;
}
const tableRef = ref<any>(null);
function onRowClick(row: UserRow, column: any) {
  if (!row.token) return;
  if (column?.type === 'expand') return;
  tableRef.value?.toggleRowExpansion(row, expanded.value !== row.token.id);
}
function onExpandChange(row: UserRow, expandedRows: UserRow[]) {
  if (!row.token) return;
  const isOpen = (expandedRows || []).some((r) => r.user.id === row.user.id);
  if (isOpen) {
    if (expanded.value !== row.token.id) {
      expanded.value = row.token.id;
      rowKeys.value = allModelKeys();
      loadExamples(row.token);
    }
  } else if (expanded.value === row.token.id) {
    expanded.value = null;
  }
}
function opencodeJsonUrl(tk: LlmToken) {
  return `/api/llm-admin/opencode-bundle?token=${encodeURIComponent(tk.id)}`;
}
function allProviders() {
  return (st.value?.providers || []).filter((p) => p.models.length).map((p) => ({ id: p.id, models: [...p.models] }));
}
// 把当前 token + 选中模型的 devflow-* 客户端条目直接写入本机 opencode.json（保留其它 provider）
async function applyConfig(tk: LlmToken) {
  applyMsg.value = '';
  await run(async () => {
    const selected = selectedProviders();
    const r = await api.applyOpencodeConfig({ token: tk.id, providers: selected.length ? selected : allProviders() });
    applyMsg.value = t('llm.config.applied', { n: r.providers.length, path: r.path });
  });
}
const examples = ref<{ nonStream: string; stream: string } | null>(null);
function primarySel() {
  const s = selectedProviders()[0];
  return s ? { id: s.id, model: pickDefaultModel(s.models) } : null;
}
async function loadExamples(tk: LlmToken) {
  examples.value = null;
  const p = primarySel();
  if (!p) return;
  const q = new URLSearchParams({ token: tk.id, pid: p.id, model: p.model });
  try { examples.value = await fetch(`/api/llm-admin/test-example?${q}`).then((x) => x.json()); } catch { /* ignore */ }
}
watch(() => rowKeys.value.join('|'), () => {
  const tk = tokens.value.find((x) => x.id === expanded.value);
  if (expanded.value && tk) loadExamples(tk);
});
</script>

<template>
  <div class="llm">
    <h3>{{ $t('llm.title') }}</h3>
    <div v-if="err" class="err">{{ err }}</div>

    <ModelSetupCard @saved="refresh" />

    <section class="card authcard" data-section="auth-users">
      <AuthSettingsHint />
    </section>

    <section class="card">
      <div class="ch">{{ $t('llm.token.title') }}</div>
      <div class="muted">{{ $t('llm.token.auth_hint') }}</div>
      <div class="muted">{{ $t('llm.token.managed_hint') }}</div>
      <div class="muted" data-field="relay-endpoint">{{ $t('llm.proxy.endpoint') }}</div>
      <div v-if="!userRows.length" class="muted">{{ $t('llm.token.none') }}</div>
      <el-table
        v-else
        ref="tableRef"
        :data="userRows"
        :row-key="(row: UserRow) => row.user.id"
        size="small"
        class="toktable"
        @row-click="onRowClick"
        @expand-change="onExpandChange"
      >
        <el-table-column type="expand" width="40">
          <template #default="{ row }">
            <div v-if="row.token && expanded === row.token.id" class="tok-body">
              <div v-for="p in st?.providers || []" :key="p.id" class="pvgroup">
                <div class="pvname">{{ p.name || p.id }}</div>
                <div v-if="p.models.length" class="models">
                  <label v-for="m in p.models" :key="m" class="mchk">
                    <input type="checkbox" :value="p.id + '::' + m" v-model="rowKeys" /> {{ m }}
                  </label>
                </div>
                <div v-else class="muted">{{ $t('llm.config.no_models') }}</div>
              </div>
              <div v-if="examples" class="tests">
                <div class="tlabel">{{ $t('llm.test.non_stream') }}</div>
                <pre class="cfg">{{ examples.nonStream }}</pre>
                <div class="row">
                  <el-button size="small" data-action="postman-example-non-stream" :disabled="!examples.nonStream || postmanRunningKey === 'example:nonStream'" @click="runInPostman(examples.nonStream, 'example:nonStream')">{{ $t('llm.test.postman') }}</el-button>
                  <el-button size="small" data-action="copy-example-non-stream" :disabled="!examples.nonStream" @click="copyExample(examples.nonStream, 'nonStream')">{{ copiedExampleKey === 'nonStream' ? $t('llm.config.copied') : $t('llm.config.copy') }}</el-button>
                </div>
                <div class="tlabel">{{ $t('llm.test.stream') }}</div>
                <pre class="cfg">{{ examples.stream }}</pre>
                <div class="row">
                  <el-button size="small" data-action="postman-example-stream" :disabled="!examples.stream || postmanRunningKey === 'example:stream'" @click="runInPostman(examples.stream, 'example:stream')">{{ $t('llm.test.postman') }}</el-button>
                  <el-button size="small" data-action="copy-example-stream" :disabled="!examples.stream" @click="copyExample(examples.stream, 'stream')">{{ copiedExampleKey === 'stream' ? $t('llm.config.copied') : $t('llm.config.copy') }}</el-button>
                </div>
              </div>
              <div v-else-if="!selectedProviders().length" class="muted">{{ $t('llm.test.need_selection') }}</div>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="$t('llm.token.employee')" min-width="120">
          <template #default="{ row }">
            <b>{{ row.user.employeeId }}</b>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.hostname')" min-width="140">
          <template #default="{ row }">
            <span>{{ row.user.hostname || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.version')" min-width="140">
          <template #default="{ row }">
            <span>{{ row.user.version || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.address')" min-width="170">
          <template #default="{ row }">
            <span>{{ userAddr(row.user) || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.user')" min-width="130">
          <template #default="{ row }">
            <span v-if="row.user.name || row.user.username">{{ row.user.name || row.user.username }}</span>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.status')" width="96">
          <template #default="{ row }">
            <el-tag v-if="row.user.revoked" type="danger" size="small">{{ $t('auth.status.revoked') }}</el-tag>
            <el-tag v-else-if="isUserExpired(row.user)" type="warning" size="small">{{ $t('auth.status.expired') }}</el-tag>
            <el-tag v-else-if="!row.user.enabled" type="info" size="small">{{ $t('auth.status.disabled') }}</el-tag>
            <el-tag v-else type="success" size="small">{{ $t('auth.status.enabled') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.online')" width="96">
          <template #default="{ row }">
            <span class="online-cell" :title="userOnlineTitle(row.user)">
              <span class="online-dot" :class="{ on: userOnline(row.user) }" />
              <span>{{ userOnline(row.user) ? $t('auth.online') : $t('auth.offline') }}</span>
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('llm.token.expires')" min-width="130">
          <template #default="{ row }">
            <template v-if="row.token">
              <span>{{ row.token.exp > 0 ? new Date(row.token.exp * 1000).toLocaleDateString() : $t('auth.never_expire') }}</span>
              <el-tag v-if="row.token.revoked" type="danger" size="small" class="tok-revoked">{{ $t('llm.token.revoked') }}</el-tag>
            </template>
            <span v-else class="muted">{{ $t('llm.token.no_token') }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.actions')" min-width="320" align="right">
          <template #default="{ row }">
            <div v-if="row.token" class="actcell">
              <div class="actbtns">
                <el-button size="small" type="primary" tag="a" :href="opencodeJsonUrl(row.token)" download data-action="download-opencode-json">
                  {{ $t('llm.config.download_json') }}
                </el-button>
                <el-button size="small" data-action="apply-local-opencode" @click="applyConfig(row.token)">
                  {{ $t('llm.config.apply_local') }}
                </el-button>
              </div>
              <div v-if="applyMsg" class="muted">{{ applyMsg }}</div>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </section>
  </div>
</template>

<style scoped>
.llm { padding: 12px; display: flex; flex-direction: column; gap: 10px; overflow: auto; height: 100%; box-sizing: border-box; }
.card { border: 1px solid var(--bd); border-radius: 8px; padding: 10px; background: var(--bg2); display: flex; flex-direction: column; gap: 8px; }
.ch { display: flex; align-items: center; justify-content: space-between; font-weight: 700; color: var(--tx1); }
.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.row input, .row select { background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 12px; }
.row .days { width: 80px; }
button { background: var(--ac); color: var(--onac); border: 1px solid var(--ac); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-family: inherit; }
button.ghost { background: var(--bg5); color: var(--tx2); border-color: var(--bd); }
button:disabled { opacity: .5; cursor: default; }
.muted { color: var(--tx4); font-size: 12px; }
.empcell { display: flex; flex-direction: column; gap: 2px; line-height: 1.35; }
.err { color: var(--err); font-size: 12px; }
.sw { font-weight: 400; font-size: 12px; display: flex; gap: 4px; align-items: center; }
.toktable { border: 1px solid var(--bd); border-radius: 6px; overflow: hidden; }
.tok-body { padding: 8px; display: flex; flex-direction: column; gap: 8px; background: var(--bg1); }
.actcell { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.actbtns { display: flex; flex-direction: row; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: nowrap; }
.actbtns :deep(.el-button + .el-button) { margin-left: 0; }
.tok-revoked { margin-left: 6px; }
.online-cell { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx2); }
.online-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); opacity: .55; }
.online-dot.on { background: #2ecc71; opacity: 1; box-shadow: 0 0 0 3px rgba(46, 204, 113, .16); }
.models { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 12px; }
.mchk { display: flex; gap: 4px; align-items: center; color: var(--tx2); }
.pvgroup { display: flex; flex-direction: column; gap: 4px; }
.pvname { color: var(--tx2); font-size: 12px; font-weight: 700; }
.tests { display: flex; flex-direction: column; gap: 4px; }
.tlabel { color: var(--tx3); font-size: 12px; margin-top: 4px; }
.cursor { color: var(--ac); }
.cfg { background: var(--bg1); border: 1px solid var(--bd); border-radius: 4px; padding: 8px; font-size: 12px; overflow: auto; max-height: 320px; white-space: pre-wrap; }
</style>
