<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';

import { ElMessageBox } from 'element-plus';
import { translate } from '@devflow/shared/i18n';
import { AI_SITE_DEFAULT_PORT } from '@devflow/shared';
import { t } from '../../i18n';
import { pickErrorText } from '../../pickFolder';
import { copyText } from '../../clipboard';
import { siteHost } from '../../siteHost';
import {
  emptyRule, type NginxApi, type NginxRule, type NginxStatus,
} from './useNginx';
import { nginxErrText } from './errors';

const props = defineProps<{
  rule: NginxRule;
  api: NginxApi;
  status?: NginxStatus | null;
  highlight?: boolean;
  draft?: boolean;
}>();
const emit = defineEmits<{ (e: 'saved', rule: NginxRule): void; (e: 'deleted'): void }>();

const root = ref<HTMLElement | null>(null);
const id = ref(props.rule.id || '');
const form = ref<NginxRule>(toForm(props.rule));
const busy = ref(false);
const msg = ref('');

const activeStatus = computed(() => props.status ?? null);
// 默认名（各语言下创建的「静态网站 / Static site」）随界面语言显示，不被历史数据锁死。
const DEFAULT_NAMES = new Set(['zh-CN', 'en'].map((l) => translate(l, 'static_site.default_name')));
function isDefaultName(v: string): boolean { return DEFAULT_NAMES.has(String(v || '').trim()); }
const displayName = computed(() => {
  const n = String(form.value.name || '').trim();
  return !n || isDefaultName(n) ? t('static_site.default_name') : form.value.name;
});
const nameText = computed({
  get: () => displayName.value,
  set: (v: string) => { form.value = { ...form.value, name: v }; },
});
const sitePrefixOf = computed(() => {
  const s = String(form.value.sitePrefix || props.rule.sitePrefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s ? `/${s}` : '';
});
const sharedSite = computed(() => props.api.site?.value || null);
const defaultDir = computed(() => String(sharedSite.value?.defaultStaticDir || ''));
function sameDir(a: string, b: string): boolean {
  const norm = (v: string) => String(v || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return !!norm(a) && norm(a) === norm(b);
}
function resolveDir(v: string): string {
  const s = String(v ?? '');
  return defaultDir.value && sameDir(s, defaultDir.value) ? '' : s;
}
const dirText = computed({
  get: () => form.value.staticDir || defaultDir.value,
  set: (v: string) => {
    form.value = { ...form.value, staticDir: resolveDir(v) };
  },
});
const accessUrl = computed(() => {
  const site = sharedSite.value;
  const host = siteHost(site?.listenHost, site?.lanHost, location.hostname);
  const port = Number(site?.listenPort) || AI_SITE_DEFAULT_PORT;
  return `http://${host}:${port}${sitePrefixOf.value}/`;
});

function toForm(r: NginxRule): NginxRule {
  const f = { ...emptyRule(), ...r } as NginxRule;
  if (r.spaFallback === undefined) f.spaFallback = true;
  if ((r.showTree === undefined || r.showTree === null) && (r.staticDir || r.defaultStatic)) f.showTree = true;
  return JSON.parse(JSON.stringify(f)) as NginxRule;
}

function scrollIntoView() {
  if (!props.highlight) return;
  void nextTick(() => root.value?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }));
}
onMounted(scrollIntoView);
watch(() => props.highlight, (v) => {
  if (!v) return;
  scrollIntoView();
});

async function pickDir() {
  msg.value = '';
  try {
    const r = await props.api.pickFolder();
    if (r.error) { msg.value = pickErrorText(r); return; }
    if (r.cancelled || !r.path) return;
    form.value = { ...form.value, staticDir: resolveDir(r.path) };
  } catch (e) { msg.value = String((e as Error)?.message || e); }
}

function restoreDefaultDir() {
  if (!defaultDir.value) return;
  form.value = { ...form.value, staticDir: '' };
  msg.value = '';
}

function clearDir() {
  form.value = { ...form.value, staticDir: '' };
}

async function doSave() {
  if (!form.value.name.trim()) { msg.value = t('nginx.required_name'); return; }
  const customDir = String(form.value.staticDir || '').trim();
  const defaultSelected = !customDir || (!!defaultDir.value && sameDir(customDir, defaultDir.value));
  const hasDir = defaultSelected ? !!defaultDir.value : true;
  if (!hasDir) { msg.value = t('static_site.pick_first'); return; }
  busy.value = true; msg.value = '';
  try {
    if (isDefaultName(form.value.name)) form.value = { ...form.value, name: t('static_site.default_name') };
    const payload = { ...form.value, staticDir: defaultSelected ? '' : customDir, defaultStatic: defaultSelected };
    delete (payload as any).lanHost;
    if (!payload.id) payload.enabled = true;
    const saved = await props.api.save(payload);
    id.value = saved.id || '';
    form.value = toForm(saved);
    msg.value = t('nginx.saved_ok');
    emit('saved', saved);
  } catch (e) { msg.value = nginxErrText(e); } finally { busy.value = false; }
}

async function doDelete() {
  if (!id.value) { emit('deleted'); return; }
  try { await ElMessageBox.confirm(t('nginx.delete_confirm'), t('nginx.delete'), { type: 'warning' }); } catch { return; }
  try {
    await props.api.remove(id.value);
    emit('deleted');
  } catch (e) { msg.value = nginxErrText(e); }
}

async function toggle() {
  if (!id.value) return;
  const running = activeStatus.value?.status === 'running';
  try {
    if (running) await props.api.stop(id.value); else await props.api.start(id.value);
  } catch (e) { msg.value = nginxErrText(e); }
}

async function copyUrl() { if (accessUrl.value) { await copyText(accessUrl.value); msg.value = t('nginx.copied'); } }
function openSite() { if (accessUrl.value) window.open(accessUrl.value, '_blank', 'noopener'); }

function statusText() {
  const s = activeStatus.value;
  if (!s) return '';
  if (s.status === 'error') return s.error || t('nginx.error');
  return s.status === 'running' ? t('nginx.running') : t('nginx.stopped');
}
</script>

<template>
  <section ref="root" class="sscard" :class="{ hl: highlight }" :data-rule-id="id || undefined">
    <div class="sshead">
      <span class="ssdot" :class="activeStatus?.status || 'stopped'" />
      <a v-if="id" class="ssname sslink" :href="accessUrl" target="_blank" rel="noopener" :title="$t('static_site.open')">{{ displayName }}</a>
      <span v-else class="ssname">{{ displayName }}</span>
      <span class="ssmode">{{ sitePrefixOf || '/' }}</span>
      <span v-if="activeStatus" class="ssstat" :class="activeStatus.status">{{ statusText() }}</span>
      <button v-if="id" class="ssbtn" :class="{ start: activeStatus?.status !== 'running' }" @click.stop="toggle">{{ activeStatus?.status === 'running' ? $t('nginx.stop') : $t('nginx.start') }}</button>
    </div>

    <div class="sscard-body">
      <div class="ssurl ssurl-top" data-field="access-url">
        <span>{{ $t('nginx.access_url') }}: <a class="ssurllink" :href="accessUrl" target="_blank" rel="noopener" :title="$t('static_site.open')"><code>{{ accessUrl }}</code></a></span>
        <button class="ssbtn" @click="copyUrl">{{ $t('nginx.copy') }}</button>
        <button class="ssbtn" @click="openSite">{{ $t('static_site.open') }}</button>
      </div>
      <div class="ssrow">
        <label>{{ $t('nginx.name') }}<input v-model="nameText" class="ssin" data-field="name" /></label>
        <label>{{ $t('static_site.prefix') }}<input v-model="form.sitePrefix" class="ssin" data-field="site-prefix" :placeholder="$t('static_site.prefix_ph')" /></label>
      </div>
      <div class="sshint">{{ $t('static_site.prefix_hint') }}</div>

      <div class="ssrow">
        <label class="ssdir">{{ $t('static_site.root_dir') }}<input v-model="dirText" class="ssin" data-field="static-dir" :placeholder="defaultDir || $t('nginx.static_dir_ph')" /></label>
        <button class="ssbtn" data-action="pick-dir" @click="pickDir">{{ $t('nginx.pick_dir') }}</button>
        <button class="ssbtn" data-action="restore-default-dir" :disabled="!defaultDir || !form.staticDir" @click="restoreDefaultDir">{{ $t('static_site.restore_default_dir') }}</button>
        <button v-if="form.staticDir && !defaultDir" class="ssbtn" @click="clearDir">{{ $t('nginx.clear_dir') }}</button>
      </div>
      <div class="sshint">{{ $t('static_site.root_hint') }}</div>
      <label class="sschk"><input v-model="form.spaFallback" type="checkbox" data-field="spa-fallback" />{{ $t('static_site.spa') }}</label>
      <div class="sshint">{{ $t('static_site.spa_hint') }}</div>
      <label class="sschk"><input v-model="form.showTree" type="checkbox" data-field="show-tree" />{{ $t('static_site.show_tree') }}</label>
      <div class="sshint">{{ $t('static_site.show_tree_hint') }}</div>

      <div class="ssactions">
        <button class="ssbtn primary" :disabled="busy" @click="doSave">{{ $t('nginx.saved') }}</button>
        <button v-if="id" class="ssbtn" :class="{ start: activeStatus?.status !== 'running' }" @click="toggle">{{ activeStatus?.status === 'running' ? $t('nginx.stop') : $t('nginx.start') }}</button>
        <button class="ssbtn" @click="doDelete">{{ $t('nginx.delete') }}</button>
        <span v-if="msg" class="ssmsg">{{ msg }}</span>
      </div>

    </div>
  </section>
</template>

<style scoped>
.sscard { border: 1px solid var(--bd); border-radius: 8px; background: var(--bg3); flex: none; }
.sscard.hl { border-color: var(--ac2); }
.sscard-body { display: flex; flex-direction: column; gap: 8px; padding: 0 10px 10px; }
.sshead { display: flex; align-items: center; gap: 8px; padding: 8px 10px; color: var(--tx2); }
.ssdot { width: 8px; height: 8px; border-radius: 50%; background: #888; flex: none; }
.ssdot.running { background: #2ecc71; }
.ssdot.error { background: #e74c3c; }
.ssname { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.sslink { color: inherit; text-decoration: none; cursor: pointer; }
.sslink:hover { color: var(--ac2); text-decoration: underline; }
.ssurllink { color: inherit; text-decoration: none; }
.ssurllink:hover code { color: var(--ac2); border-color: var(--ac2); }
.ssmode { opacity: .6; font-size: 12px; }
.ssrow { display: flex; gap: 10px; align-items: flex-end; flex-wrap: wrap; }
.sscard-body label { display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: var(--tx2); }
.ssdir { flex: 0 1 320px; min-width: 180px; max-width: 320px; }
.ssdir .ssin { width: 100%; box-sizing: border-box; }
.sschk { flex-direction: row !important; align-items: center; gap: 6px; }
.ssin { background: var(--bg2); border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 4px 6px; }
.sshint { font-size: 12px; color: var(--tx4); }
.ssbtn { background: var(--bg2); border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
.ssbtn:disabled { opacity: .5; cursor: default; }
.ssbtn.primary { border-color: var(--ac2); color: var(--ac2); }
.ssbtn.start { background: #16a34a; border-color: #16a34a; color: #fff; font-weight: 600; font-size: 14px; padding: 8px 22px; border-radius: 8px; }
.ssbtn.start:hover { background: #15803d; border-color: #15803d; }
.ssactions, .ssurl { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ssurl-top { padding: 8px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg1); }
.ssurl code { font-family: ui-monospace, Consolas, monospace; font-size: 11px; color: var(--tx3); background: var(--bg2); border: 1px solid var(--bd); border-radius: 6px; padding: 4px 6px; overflow-wrap: anywhere; }
.ssstat.running { color: #2ecc71; }
.ssstat.error { color: #e74c3c; }
.ssmsg { color: var(--ac2); }
</style>
