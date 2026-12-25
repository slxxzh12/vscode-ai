<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch, computed } from 'vue';
import { useLlm, type LlmStatus, type LlmToken, type LlmPluginEntry } from '../useLlm';
import { useAuth, type AuthUser } from '../auth/useAuth';
import { isOnline, fmtTime } from '../collaboration/usagePeers';
import ModelSetupCard from './ModelSetupCard.vue';
import AuthSettingsHint from '../auth/AuthSettingsHint.vue';
import { t } from '../i18n';

const api = useLlm();
const authApi = useAuth();
const st = ref<LlmStatus | null>(null);
const tokens = ref<LlmToken[]>([]);
const authUsers = ref<AuthUser[]>([]);
const pluginList = ref<LlmPluginEntry[]>([]);
const pluginDir = ref('');
const pluginTemplate = ref('');
const pluginDefaultFile = ref('');
const pluginDefaultTemplate = ref('');
const exampleCopied = ref(false);
let exampleTimer: ReturnType<typeof setTimeout> | null = null;
const err = ref('');
const expanded = ref<string | null>(null);
const rowKeys = ref<string[]>([]);
const rowManual = ref<Record<string, string>>({});
const allModelKeys = () => (st.value?.providers || []).flatMap((p) => p.models.map((m) => `${p.id}::${m}`));
const configText = ref('');
const copied = ref(false);
const applyMsg = ref('');
let copyTimer: ReturnType<typeof setTimeout> | null = null;
const userTokenMap = computed(() => {
  const m = new Map<string, LlmToken>();
  for (const tk of tokens.value) if (tk.employeeId && !m.has(tk.employeeId)) m.set(tk.employeeId, tk);
  return m;
});
const userRows = computed(() => authUsers.value.map((u) => ({ user: u, token: userTokenMap.value.get(u.employeeId) || null })));

// —— 中转接口说明/curl 示例（每个已配置 provider 的每个模型都生成一条）——
interface TestCurlItem { key: string; label: string; url: string; curl: string }
function providerRelayBase(p: { id: string; baseURL: string }): string {
  let bp = '';
  try { bp = new URL(p.baseURL).pathname.replace(/\/+$/, ''); } catch { bp = ''; }
  return `http://${st.value?.host}:${st.value?.port}/api/llm/${encodeURIComponent(p.id)}${bp}`;
}
const testCurls = computed<TestCurlItem[]>(() => {
  const out: TestCurlItem[] = [];
  for (const p of st.value?.providers || []) {
    const base = providerRelayBase(p);
    const models = Array.isArray(p.models) && p.models.length ? p.models : ['<model>'];
    for (const model of models) {
      const url = `${base}/chat/completions`;
      out.push({
        key: `${p.id}::${model}`,
        label: `${p.id} · ${model}`,
        url,
        curl: `curl "${url}" -H "Content-Type: application/json" -H "Authorization: Bearer <JWT>" -d '{"model":"${model}","messages":[{"role":"user","content":"Hello!"}]}'`,
      });
    }
  }
  return out;
});
const copiedCurlKey = ref('');
let curlTimer: ReturnType<typeof setTimeout> | null = null;
async function copyCurl(item: TestCurlItem) {
  try {
    await navigator.clipboard.writeText(item.curl);
    copiedCurlKey.value = item.key;
    if (curlTimer) clearTimeout(curlTimer);
    curlTimer = setTimeout(() => { copiedCurlKey.value = ''; }, 1500);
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
    await loadAuthTokens();
    const pl = await api.plugins();
    pluginList.value = pl.entries;
    pluginDir.value = pl.dir || '';
    pluginTemplate.value = pl.template || '';
    pluginDefaultFile.value = pl.defaultFile || '';
    pluginDefaultTemplate.value = pl.defaultTemplate || '';
  } catch (e: any) {
    err.value = t('llm.failed', { msg: e?.message || e });
  }
}
function tokenOnline(tk: LlmToken): boolean { return isOnline(tk.lastUsedAt); }
function tokenStateTitle(tk: LlmToken): string {
  const state = tokenOnline(tk) ? t('usage.online') : t('usage.offline');
  return tk.lastUsedAt ? `${state} · ${t('llm.token.last_used')} ${fmtTime(tk.lastUsedAt)}` : state;
}

let tokenTimer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void refresh();
  tokenTimer = setInterval(() => { void loadAuthTokens(); }, 15000);
});
onBeforeUnmount(() => {
  if (tokenTimer) { clearInterval(tokenTimer); tokenTimer = null; }
  if (copyTimer) clearTimeout(copyTimer);
  if (curlTimer) clearTimeout(curlTimer);
});

async function run(fn: () => Promise<unknown>) {
  err.value = '';
  try { await fn(); await refresh(); } catch (e: any) { err.value = t('llm.failed', { msg: e?.message || e }); }
}
const reloadPlugins = () => run(() => api.reloadPlugins());
const openPluginsDir = () => run(() => api.revealPlugins());
const createExample = () => run(() => api.createPluginExample());
const shownPluginTemplate = computed(() => pluginDefaultTemplate.value || pluginTemplate.value);
async function copyExample() {
  if (!shownPluginTemplate.value) return;
  try {
    await navigator.clipboard.writeText(shownPluginTemplate.value);
    exampleCopied.value = true;
    if (exampleTimer) clearTimeout(exampleTimer);
    exampleTimer = setTimeout(() => { exampleCopied.value = false; }, 1500);
  } catch { /* ignore */ }
}
function selectedProviders() {
  const out: { id: string; models: string[] }[] = [];
  for (const p of st.value?.providers || []) {
    if (p.models.length) {
      const models = p.models.filter((m) => rowKeys.value.includes(`${p.id}::${m}`));
      if (models.length) out.push({ id: p.id, models });
    } else {
      const manual = (rowManual.value[p.id] || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (manual.length) out.push({ id: p.id, models: manual });
    }
  }
  return out;
}
function toggleToken(tk: LlmToken) {
  if (expanded.value === tk.id) { expanded.value = null; return; }
  expanded.value = tk.id;
  rowKeys.value = allModelKeys();
  rowManual.value = {};
  configText.value = '';
  loadExamples(tk);
}
async function genConfig(tk: LlmToken) {
  await run(async () => {
    const r = await api.config(tk.id, selectedProviders());
    configText.value = r.config;
  });
}
function bundleUrl(tk: LlmToken) {
  const q = new URLSearchParams({ token: tk.id });
  for (const sel of selectedProviders()) for (const m of sel.models) { q.append('pid', sel.id); q.append('model', m); }
  return `/api/llm-admin/opencode-bundle?${q.toString()}`;
}
function opencodeJsonUrl(tk: LlmToken) {
  return `/api/llm-admin/opencode-bundle?token=${encodeURIComponent(tk.id)}`;
}
// 把当前 token + 选中模型的 devflow-* 客户端条目直接写入本机 opencode.json（保留其它 provider）
async function applyConfig(tk: LlmToken) {
  applyMsg.value = '';
  await run(async () => {
    const r = await api.applyOpencodeConfig({ token: tk.id, providers: selectedProviders() });
    applyMsg.value = t('llm.config.applied', { n: r.providers.length, path: r.path });
  });
}
const examples = ref<{ nonStream: string; stream: string } | null>(null);
const testing = ref(false);
const testStatus = ref<number | null>(null);
const testOut = ref('');
function primarySel() {
  const s = selectedProviders()[0];
  return s ? { id: s.id, model: s.models[0] } : null;
}
async function loadExamples(tk: LlmToken) {
  examples.value = null;
  const p = primarySel();
  if (!p) return;
  const q = new URLSearchParams({ token: tk.id, pid: p.id, model: p.model });
  try { examples.value = await fetch(`/api/llm-admin/test-example?${q}`).then((x) => x.json()); } catch { /* ignore */ }
}
async function runTest(tk: LlmToken, stream: boolean) {
  err.value = '';
  const sel = selectedProviders()[0];
  if (!sel) { err.value = t('llm.test.need_selection'); return; }
  const p = st.value?.providers.find((x) => x.id === sel.id);
  let basePath = '';
  try { basePath = new URL(p?.baseURL || '').pathname.replace(/\/+$/, ''); } catch { basePath = ''; }
  const url = `/api/llm/${encodeURIComponent(sel.id)}${basePath}/chat/completions`;
  testing.value = true; testStatus.value = null; testOut.value = '';
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tk.jwt}` },
      body: JSON.stringify({ model: sel.models[0], messages: [{ role: 'user', content: 'Hello!' }], ...(stream ? { stream: true } : {}) }),
    });
    testStatus.value = r.status;
    if (!r.body) { testOut.value = await r.text(); return; }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      testOut.value += dec.decode(value, { stream: true });
    }
  } catch (e: any) {
    err.value = t('llm.failed', { msg: e?.message || e });
  } finally {
    testing.value = false;
  }
}
watch(() => rowKeys.value.join('|'), () => {
  const tk = tokens.value.find((x) => x.id === expanded.value);
  if (expanded.value && tk) loadExamples(tk);
});
async function copyConfig() {
  if (!configText.value) return;
  try {
    await navigator.clipboard.writeText(configText.value);
    copied.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = false; }, 1500);
  } catch { /* ignore */ }
}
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
      <div class="ch">{{ $t('llm.plugins.title') }}
        <span class="row">
          <button class="ghost" @click="reloadPlugins">{{ $t('llm.plugins.reload') }}</button>
          <button class="ghost" @click="createExample">{{ $t('llm.plugins.new') }}</button>
          <button class="ghost" @click="openPluginsDir">{{ $t('llm.plugins.open') }}</button>
        </span>
      </div>
      <div v-if="pluginDefaultFile" class="muted" data-field="default-plugin-file">{{ $t('llm.plugins.default_file', { file: pluginDefaultFile }) }}</div>
      <div class="muted">{{ $t('llm.plugins.dir', { dir: pluginDir }) }}</div>
      <div class="muted">{{ $t('llm.plugins.hint') }}</div>
      <div v-if="!pluginList.length" class="muted">{{ $t('llm.plugins.empty') }}</div>
      <div v-for="p in pluginList" :key="p.file + '::' + p.name" class="prow">
        <b>{{ p.name || p.file }}</b>
        <span class="muted">{{ p.file }} · p{{ p.priority }}</span>
        <span v-if="p.error" class="warn">{{ $t('llm.plugins.error') }}</span>
      </div>
      <details class="ex">
        <summary>{{ $t('llm.plugins.example.title') }}
          <button class="ghost" @click.prevent="copyExample">{{ exampleCopied ? $t('llm.plugins.example.copied') : $t('llm.plugins.example.copy') }}</button>
        </summary>
        <pre class="cfg">{{ shownPluginTemplate }}</pre>
      </details>
    </section>

    <section class="card">
      <div class="ch">{{ $t('llm.token.title') }}</div>
      <div class="muted">{{ $t('llm.token.auth_hint') }}</div>
      <div class="muted">{{ $t('llm.token.managed_hint') }}</div>
      <div class="muted" data-field="relay-endpoint">{{ $t('llm.proxy.endpoint') }}</div>
      <div v-if="testCurls.length" class="testcurls">
        <div v-for="item in testCurls" :key="item.key" class="testcurl">
          <div class="row">
            <b class="tlabel">{{ item.label }}</b>
            <a class="urllink" :href="item.url" target="_blank" rel="noopener">{{ item.url }}</a>
            <button class="ghost" data-action="copy-test-curl" @click="copyCurl(item)">{{ copiedCurlKey === item.key ? $t('llm.config.copied') : $t('llm.config.copy') }}</button>
          </div>
          <pre class="cfg">{{ item.curl }}</pre>
        </div>
      </div>
      <div v-else class="muted">{{ $t('llm.test.need_selection') }}</div>
      <div v-if="!userRows.length" class="muted">{{ $t('llm.token.none') }}</div>
      <div v-for="row in userRows" :key="row.user.id" class="tok">
        <div class="trow" :class="{ 'trow-click': !!row.token }" @click="row.token && toggleToken(row.token)">
          <span class="tok-dot" :class="{ on: row.token && tokenOnline(row.token) }" :title="row.token ? tokenStateTitle(row.token) : $t('llm.token.no_token')" :aria-label="row.token && tokenOnline(row.token) ? $t('usage.online') : $t('usage.offline')" />
          <b>{{ row.user.employeeId }}</b>
          <span v-if="row.user.name || row.user.username" class="muted">{{ row.user.name || row.user.username }}</span>
          <span v-if="!row.user.enabled" class="warn">{{ $t('llm.token.disabled') }}</span>
          <template v-if="row.token">
            <span class="tokstate" :class="{ on: tokenOnline(row.token) }">{{ tokenOnline(row.token) ? $t('usage.online') : $t('usage.offline') }}</span>
            <span class="muted">{{ row.token.exp > 0 ? new Date(row.token.exp * 1000).toLocaleDateString() : $t('auth.never_expire') }}{{ row.token.revoked ? ' · ' + $t('llm.token.revoked') : '' }}</span>
            <a class="dlbtn dlbtn-sm" :href="opencodeJsonUrl(row.token)" download @click.stop>{{ $t('llm.config.download_json') }}</a>
          </template>
          <span v-else class="tokstate">{{ $t('llm.token.no_token') }}</span>
        </div>
        <div v-if="row.token && expanded === row.token.id" class="tok-body">
          <div class="row">
            <button @click="genConfig(row.token)">{{ $t('llm.config.generate') }}</button>
            <button :disabled="!configText" @click="copyConfig">{{ copied ? $t('llm.config.copied') : $t('llm.config.copy') }}</button>
            <a class="dlbtn" :href="opencodeJsonUrl(row.token)" download>{{ $t('llm.config.download_json') }}</a>
            <a class="dlbtn" :href="bundleUrl(row.token)" download>{{ $t('llm.config.download') }}</a>
            <button class="ghost" @click="applyConfig(row.token)">{{ $t('llm.config.apply_local') }}</button>
            <button class="ghost" @click="rowKeys = allModelKeys()">{{ $t('llm.config.all') }}</button>
            <button class="ghost" @click="rowKeys = []">{{ $t('llm.config.none') }}</button>
          </div>
          <div v-if="applyMsg" class="muted">{{ applyMsg }}</div>
          <div v-for="p in st?.providers || []" :key="p.id" class="pvgroup">
            <div class="pvname">{{ p.id }}</div>
            <div v-if="p.models.length" class="models">
              <label v-for="m in p.models" :key="m" class="mchk">
                <input type="checkbox" :value="p.id + '::' + m" v-model="rowKeys" /> {{ m }}
              </label>
            </div>
            <div v-else class="row">
              <input v-model="rowManual[p.id]" :placeholder="$t('llm.config.manual')" />
            </div>
          </div>
          <div v-if="examples" class="tests">
            <div class="tlabel">{{ $t('llm.test.non_stream') }}</div>
            <pre class="cfg">{{ examples.nonStream }}</pre>
            <button class="ghost" :disabled="testing" @click="runTest(row.token, false)">{{ $t('llm.test.run') }}</button>
            <div class="tlabel">{{ $t('llm.test.stream') }}</div>
            <pre class="cfg">{{ examples.stream }}</pre>
            <button class="ghost" :disabled="testing" @click="runTest(row.token, true)">{{ $t('llm.test.run') }}</button>
            <div v-if="testing || testStatus !== null" class="tlabel">{{ $t('llm.test.response') }} <span v-if="testStatus !== null">· HTTP {{ testStatus }}</span></div>
            <pre v-if="testing || testOut" class="cfg">{{ testOut }}<span v-if="testing" class="cursor">▊</span></pre>
          </div>
          <div v-else-if="!selectedProviders().length" class="muted">{{ $t('llm.test.need_selection') }}</div>
          <div class="muted">{{ $t('llm.config.download_hint') }}</div>
          <pre v-if="configText" class="cfg">{{ configText }}</pre>
        </div>
      </div>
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
.testcurls { display: flex; flex-direction: column; gap: 8px; }
.testcurl { display: flex; flex-direction: column; gap: 4px; }
.urllink { color: var(--ac2); font-size: 12px; text-decoration: none; overflow-wrap: anywhere; }
.urllink:hover { text-decoration: underline; }
.warn { color: var(--warn); font-size: 12px; }
.err { color: var(--err); font-size: 12px; }
.prow, .trow { display: flex; gap: 8px; align-items: center; font-size: 12px; }
.tok-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); opacity: .5; }
.tok-dot.on { background: #2ecc71; opacity: 1; box-shadow: 0 0 0 0 rgba(46, 204, 113, .6); animation: tok-breath 1.6s ease-in-out infinite; }
@keyframes tok-breath {
  0% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, .55); }
  50% { opacity: 1; box-shadow: 0 0 0 6px rgba(46, 204, 113, 0); }
  100% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, 0); }
}
.tokstate { flex: none; color: var(--tx4); font-size: 11px; }
.tokstate.on { color: var(--ac2); }
.prow .muted, .trow .muted { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sw { font-weight: 400; font-size: 12px; display: flex; gap: 4px; align-items: center; }
.tok { border: 1px solid var(--bd); border-radius: 6px; overflow: hidden; }
.trow-click { cursor: pointer; padding: 6px 8px; }
.tok-body { padding: 8px; display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--bd); background: var(--bg1); }
.models { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 12px; }
.mchk { display: flex; gap: 4px; align-items: center; color: var(--tx2); }
.pvgroup { display: flex; flex-direction: column; gap: 4px; }
.pvname { color: var(--tx2); font-size: 12px; font-weight: 700; }
.tests { display: flex; flex-direction: column; gap: 4px; }
.tlabel { color: var(--tx3); font-size: 12px; margin-top: 4px; }
.cursor { color: var(--ac); }
.dlbtn { display: inline-flex; align-items: center; background: var(--ac); color: var(--onac); border: 1px solid var(--ac); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-family: inherit; text-decoration: none; font-size: 13px; }
.dlbtn-sm { flex: none; padding: 2px 8px; font-size: 11px; margin-left: auto; }
.cfg { background: var(--bg1); border: 1px solid var(--bd); border-radius: 4px; padding: 8px; font-size: 12px; overflow: auto; max-height: 320px; white-space: pre-wrap; }
.ex summary { cursor: pointer; color: var(--tx2); font-size: 12px; display: flex; gap: 8px; align-items: center; }
.ex .cfg { margin-top: 8px; }
</style>
