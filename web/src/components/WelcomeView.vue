<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { DEFAULT_STATIC_SITE_PREFIX } from '@devflow/shared';
import { groupMiniTools, type ToolId } from '../tools/catalog';
import type { RecentSession } from '../recentSessions';
import { ISSUES_URL } from '../marketApps';
import { splitPathForEllipsis } from '../pathEllipsis';

const props = withDefaults(defineProps<{ sessions?: RecentSession[] }>(), { sessions: () => [] });

const RECENT_INITIAL = 11;
const RECENT_PAGE = 20;
const recentLimit = ref(RECENT_INITIAL);
const shownSessions = computed(() => props.sessions.slice(0, recentLimit.value));
function onMore() {
  if (recentLimit.value < props.sessions.length) recentLimit.value += RECENT_PAGE;
  else emit('open-all-sessions');
}
const recentMinimized = ref(false);
function minimizeRecent() {
  recentMinimized.value = true;
}
function expandRecent() {
  recentMinimized.value = false;
}
const emit = defineEmits<{
  (e: 'new-agent'): void;
  (e: 'add-directory'): void;
  (e: 'open-tool', id: ToolId): void;
  (e: 'open-session', session: RecentSession): void;
  (e: 'open-all-sessions'): void;
  (e: 'open-message-search'): void;
}>();
const GROUPS = groupMiniTools();
const ROWS = (() => {
  const inline = GROUPS.filter((g) => g.id === 'data' || g.id === 'ops');
  const rest = GROUPS.filter((g) => g.id !== 'data' && g.id !== 'ops');
  return inline.length > 1 ? rest.map((g) => [g]).concat([inline]) : GROUPS.map((g) => [g]);
})();

function pad(n: number): string { return String(n).padStart(2, '0'); }
function cwdHead(p: string): string { return splitPathForEllipsis(p).head; }
function cwdTail(p: string): string { return splitPathForEllipsis(p).tail; }
function fmtTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return hm;
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}-${md}`;
}

const PPT_DEMOS = [
  { key: 'mars', file: 'cool-cover-astronomy-mars.md' },
  { key: 'saturn', file: 'cool-cover-astronomy-saturn.md' },
  { key: 'moon', file: 'cool-cover-astronomy-moon.md' },
];
const DEFAULT_SITE_PORT = 22300;
function defaultPptUrl(): string {
  const host = location.hostname || '127.0.0.1';
  return `http://${host}:${DEFAULT_SITE_PORT}${DEFAULT_STATIC_SITE_PREFIX}/`;
}
const staticSiteUrl = ref(defaultPptUrl());
const staticSiteHref = computed(() => staticSiteUrl.value || defaultPptUrl());
function prefixOf(rule: any): string {
  const s = String(rule?.sitePrefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s ? `/${s}` : '';
}
function openStaticSite() {
  window.open(staticSiteHref.value, '_blank', 'noopener');
}
onMounted(async () => {
  try {
    const r = await fetch('/api/nginx/rules');
    const j: any = await r.json();
    const status = j?.status && typeof j.status === 'object' ? j.status : {};
    const sites = (Array.isArray(j?.items) ? j.items : []).filter((x: any) => x && (x.staticDir || x.defaultStatic) && x.enabled !== false && status[x.id]?.status !== 'error');
    const rule = sites.find((x: any) => x.name === 'demo_ppt') || sites[0];
    const site = j?.site || {};
    const host = site.listenHost && site.listenHost !== '0.0.0.0' ? String(site.listenHost) : location.hostname;
    const port = Number(site.listenPort) || DEFAULT_SITE_PORT;
    staticSiteUrl.value = rule
      ? `http://${host}:${port}${prefixOf(rule)}/`
      : `http://${host}:${port}${DEFAULT_STATIC_SITE_PREFIX}/`;
  } catch { /* keep default current-package ppt url */ }
});
</script>

<template>
  <div class="welcome">
    <div class="wlayout">
      <div class="winner">
        <div class="whero">
          <div class="wbrand">
            <a class="wlogo-link" :href="ISSUES_URL" target="_blank" rel="noopener" :title="$t('term.about.feedback')" :aria-label="$t('term.about.feedback')">
              <svg class="wlogo" viewBox="0 0 64 64" aria-hidden="true">
                <defs>
                  <radialGradient id="bhGlow" cx="50%" cy="50%" r="50%">
                    <stop offset="55%" stop-color="#0a0f18" />
                    <stop offset="72%" stop-color="#3b9cff" stop-opacity=".85" />
                    <stop offset="100%" stop-color="#3b9cff" stop-opacity="0" />
                  </radialGradient>
                </defs>
                <circle cx="32" cy="32" r="30" fill="url(#bhGlow)" />
                <circle cx="32" cy="32" r="15" fill="#05070c" />
                <ellipse cx="32" cy="32" rx="27" ry="9" fill="none" stroke="#7ec8ff" stroke-width="2.5" opacity=".9" transform="rotate(-18 32 32)" />
                <ellipse cx="32" cy="32" rx="23" ry="7" fill="none" stroke="#3b9cff" stroke-width="1.5" opacity=".6" transform="rotate(-18 32 32)" />
              </svg>
            </a>
            <div class="wbrandname">{{ $t('brand.title') }}</div>
          </div>
          <div class="wsub">{{ $t('welcome.subtitle') }}</div>
          <div class="wactions">
            <button class="wprimary" @click="emit('new-agent')">
              <span class="wplus">＋</span>
              <span class="wtext">
                <span class="wmain">{{ $t('welcome.new_agent') }}</span>
                <span class="whint">{{ $t('welcome.new_agent_hint') }}</span>
              </span>
            </button>
            <button class="wprimary wsecondary" @click="emit('add-directory')">
              <span class="wplus">＋</span>
              <span class="wtext">
                <span class="wmain">{{ $t('welcome.add_folder') }}</span>
                <span class="whint">{{ $t('welcome.add_folder_hint') }}</span>
              </span>
            </button>
            <button class="wprimary wsecondary wstatic" @click="openStaticSite">
              <span class="wplus">🌐</span>
              <span class="wtext">
                <span class="wmain">{{ $t('welcome.static_site') }}</span>
                <span class="whint">{{ staticSiteHref }}</span>
              </span>
            </button>
          </div>
        </div>

        <section class="wppt" :aria-label="$t('welcome.ppt_demo_title')">
          <div class="wpthead">{{ $t('welcome.ppt_demo_title') }}</div>
          <div class="wpthint">{{ $t('welcome.ppt_demo_hint') }}</div>
          <div class="wptcards">
            <div v-for="d in PPT_DEMOS" :key="d.key" class="wptcard">
              <div class="wptfile">{{ d.file }}</div>
              <div class="wptrow"><span class="wptk">{{ $t('welcome.ppt_reporter') }}</span><span class="wptv">{{ $t('welcome.ppt_demo_' + d.key + '_author') }}</span></div>
              <div class="wptrow"><span class="wptk">{{ $t('welcome.ppt_department') }}</span><span class="wptv">{{ $t('welcome.ppt_demo_' + d.key + '_dept') }}</span></div>
              <div class="wptrow"><span class="wptk">{{ $t('welcome.ppt_team') }}</span><span class="wptv">{{ $t('welcome.ppt_demo_' + d.key + '_team') }}</span></div>
            </div>
          </div>
          <div class="wptfoot">
            <div class="wptdefault">{{ $t('welcome.ppt_demo_default') }}</div>
            <button class="wptopen" @click="openStaticSite">{{ $t('welcome.ppt_demo_open') }}</button>
          </div>
        </section>

        <div class="wtools">
          <div class="wthead">{{ $t('welcome.tools_title') }}</div>
          <div class="wthint">{{ $t('welcome.tools_hint') }}</div>
          <div v-for="row in ROWS" :key="row.map((g) => g.id).join('+')" class="wrow">
            <div v-for="g in row" :key="g.id" class="wgroup" :style="{ flex: g.tools.length }">
              <div class="wgtitle">{{ $t(g.labelKey) }}</div>
              <div class="wgrid">
                <button v-for="x in g.tools" :key="x.id" class="tcard" :title="$t(x.labelKey)" @click="emit('open-tool', x.id)">
                  <span class="ticon">{{ x.icon }}</span>
                  <span class="tname">{{ $t(x.labelKey) }}</span>
                  <span class="tdesc">{{ $t(x.descKey) }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <aside v-if="!recentMinimized" class="wrecent">
      <button class="wrcollapse" :title="$t('welcome.recent_minimize')" :aria-label="$t('welcome.recent_minimize')" @click="minimizeRecent">
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8.5 6l-4 3.5z" fill="currentColor" /></svg>
      </button>
      <div class="wrhead">
        <span class="wrtitle">{{ $t('welcome.recent_title') }}</span>
        <span class="wrcount">{{ shownSessions.length }}</span>
      </div>
      <div v-if="!shownSessions.length" class="wrempty">{{ $t('welcome.recent_empty') }}</div>
      <div v-else class="wrlist">
        <button v-for="s in shownSessions" :key="s.id" class="wrrow" :title="s.name" @click="emit('open-session', s)">
          <span class="wrdot" :class="{ on: s.running }" />
          <span class="wrbody">
            <span class="wrname">{{ s.name }}</span>
            <span class="wrmeta">
              <span v-if="s.cwd" class="wrcwd" :title="s.cwd"><span class="wrcwd-head">{{ cwdHead(s.cwd) }}</span><span class="wrcwd-tail">{{ cwdTail(s.cwd) }}</span></span>
              <span class="wrtime">{{ fmtTime(s.updatedAt) }}</span>
            </span>
          </span>
        </button>
      </div>
      <button class="wrmore" @click="onMore">{{ $t('welcome.recent_more') }}</button>
      <button class="wrsearch" @click="emit('open-message-search')">{{ $t('welcome.recent_search') }}</button>
    </aside>
    <button v-if="recentMinimized" class="wrecent-fab" :title="$t('welcome.recent_expand')" :aria-label="$t('welcome.recent_expand')" @click="expandRecent">
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2.5 3.5 6l4 3.5z" fill="currentColor" /></svg>
    </button>
  </div>
</template>
<style scoped>
.welcome { position: absolute; inset: 0; z-index: 4; background: radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--ac) 8%, transparent), transparent 55%), var(--bg1); color: var(--tx); overflow: auto; display: flex; flex-direction: column; align-items: center; padding: 20px 408px 20px 28px; box-sizing: border-box; font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif; }
.wlayout { margin: auto; width: 100%; max-width: 1180px; display: flex; align-items: flex-start; justify-content: center; gap: 36px; }
.winner { flex: 1; min-width: 0; max-width: 760px; display: flex; flex-direction: column; align-items: center; gap: 18px; }
.whero { display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; max-width: 640px; }
.wbrand { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.wlogo-link { display: inline-flex; }
.wlogo { width: 120px; height: 120px; display: block; }
.wbrandname { color: var(--tx1); font-size: 38px; font-weight: 800; letter-spacing: 1px; line-height: 1.15; }
.wsub { color: var(--tx3); font-size: 14px; line-height: 1.6; }
.wactions { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 8px; }
.wprimary { display: flex; align-items: center; gap: 14px; background: var(--ac); color: var(--onac); border: none; border-radius: 12px; padding: 14px 26px; cursor: pointer; }
.wprimary:hover { filter: brightness(1.08); }
.wsecondary { background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); }
.wsecondary:hover { border-color: var(--ac2); color: var(--ac2); filter: none; }
.wstatic .whint { word-break: break-all; text-align: left; }
.wplus { font-size: 22px; line-height: 1; }
.wtext { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
.wmain { font-size: 15px; font-weight: 600; }
.whint { font-size: 11px; opacity: .85; }
.wppt { width: 100%; max-width: 760px; border: 1px solid var(--bd); border-radius: 14px; background: var(--bg1); padding: 12px 14px; box-sizing: border-box; text-align: left; }
.wpthead { color: var(--tx1); font-size: 14px; font-weight: 600; margin-bottom: 2px; }
.wpthint { color: var(--tx4); font-size: 12px; line-height: 1.5; margin-bottom: 8px; }
.wptcards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 8px; }
.wptcard { border: 1px solid var(--bd); border-radius: 10px; padding: 8px 10px; background: var(--bg2); min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.wptfile { color: var(--ac2); font-size: 11px; font-family: Consolas, "Courier New", monospace; word-break: break-all; margin-bottom: 2px; }
.wptrow { display: flex; gap: 6px; font-size: 11px; line-height: 1.45; min-width: 0; }
.wptk { color: var(--tx4); flex: none; }
.wptv { color: var(--tx2); min-width: 0; word-break: break-word; }
.wptfoot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 10px; flex-wrap: wrap; }
.wptdefault { color: var(--tx3); font-size: 11px; line-height: 1.5; flex: 1; min-width: 200px; }
.wptopen { background: transparent; border: 1px solid var(--bd); border-radius: 8px; color: var(--ac2); padding: 6px 12px; font-size: 12px; cursor: pointer; font-family: inherit; flex: none; }
.wptopen:hover { border-color: var(--ac2); background: color-mix(in srgb, var(--ac) 10%, transparent); }
.wtools { width: 100%; max-width: 760px; }
.wthead { color: var(--tx1); font-size: 14px; font-weight: 600; margin-bottom: 2px; }
.wthint { color: var(--tx4); font-size: 12px; margin-bottom: 8px; }
.wrow { display: flex; align-items: flex-start; gap: 0 14px; margin-bottom: 8px; }
.wrow:last-child { margin-bottom: 0; }
.wgroup { min-width: 0; }
.wgtitle { color: var(--tx4); font-size: 11px; font-weight: 600; margin: 0 0 5px; }
.wgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: 8px; }
.tcard { display: flex; flex-direction: column; align-items: center; gap: 3px; background: var(--bg1); border: 1px solid var(--bd); color: var(--tx2); border-radius: 12px; padding: 10px 8px; cursor: pointer; text-align: center; }
.tcard:hover { border-color: var(--ac2); color: var(--ac2); }
.ticon { font-size: 22px; line-height: 1; }
.tname { font-size: 13px; font-weight: 600; }
.tdesc { color: var(--tx4); font-size: 11px; line-height: 1.35; }
.wrecent { position: absolute; top: 12px; right: 12px; bottom: 12px; width: 380px; display: flex; flex-direction: column; background: linear-gradient(180deg, color-mix(in srgb, var(--bg2) 70%, transparent), color-mix(in srgb, var(--bg1) 90%, transparent)); border: 1px solid color-mix(in srgb, var(--bd) 60%, transparent); border-radius: 14px; padding: 14px; gap: 10px; box-sizing: border-box; }
.wrcollapse { position: absolute; left: 0; top: 50%; transform: translate(-50%, -50%); width: 16px; height: 46px; display: inline-flex; align-items: center; justify-content: center; padding: 0; background: color-mix(in srgb, var(--bg2) 80%, transparent); border: 1px solid color-mix(in srgb, var(--bd) 60%, transparent); border-radius: 999px; color: var(--tx4); cursor: pointer; transition: color .15s, border-color .15s, background .15s; }
.wrcollapse:hover { color: var(--ac2); border-color: var(--ac2); }
.wrcollapse svg { width: 10px; height: 10px; }
.wrhead { display: flex; align-items: center; gap: 8px; color: var(--tx1); font-size: 13px; font-weight: 600; padding: 2px 4px 2px; flex: none; }
.wrtitle { display: inline-flex; align-items: center; gap: 8px; }
.wrtitle::before { content: ""; width: 3px; height: 13px; border-radius: 2px; background: var(--ac); }
.wrcount { min-width: 20px; height: 18px; padding: 0 6px; display: inline-flex; align-items: center; justify-content: center; color: var(--tx3); background: var(--bg3); border-radius: 999px; font-size: 11px; font-weight: 500; box-sizing: border-box; }
.wrempty { color: var(--tx4); font-size: 12px; padding: 26px 10px; text-align: center; border: 1px dashed var(--bd); border-radius: 10px; }
.wrlist { display: flex; flex-direction: column; gap: 4px; overflow: auto; min-height: 0; padding-right: 2px; }
.wrlist::-webkit-scrollbar { width: 6px; }
.wrlist::-webkit-scrollbar-thumb { background: var(--bg4, var(--bd)); border-radius: 999px; }
.wrrow { display: flex; align-items: flex-start; gap: 10px; width: 100%; text-align: left; background: transparent; border: 1px solid transparent; border-radius: 10px; padding: 10px; color: var(--tx2); cursor: pointer; font-family: inherit; box-sizing: border-box; transition: background .15s, border-color .15s, color .15s; }
.wrrow:hover { background: var(--bg3); border-color: var(--bd); color: var(--tx1); }
.wrdot { flex: none; width: 8px; height: 8px; margin-top: 5px; border-radius: 50%; background: var(--tx6); }
.wrdot.on { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent); animation: wr-live-blink 1.2s ease-in-out infinite; }
@keyframes wr-live-blink { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.85); } }
.wrbody { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.wrname { font-size: 13px; font-weight: 600; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wrmeta { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--tx4); font-size: 11px; }
.wrcwd { flex: 1; min-width: 0; display: flex; white-space: nowrap; }
.wrcwd-head { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wrcwd-tail { flex: 0 0 auto; white-space: nowrap; }
.wrtime { flex: none; font-variant-numeric: tabular-nums; }
.wrmore { flex: none; width: 100%; background: transparent; border: 1px solid var(--bd); border-radius: 8px; color: var(--ac2); padding: 8px 10px; font-size: 12px; cursor: pointer; }
.wrmore:hover { border-color: var(--ac2); background: color-mix(in srgb, var(--ac) 10%, transparent); }
.wrsearch { flex: none; width: 100%; background: transparent; border: 1px solid var(--bd); border-radius: 8px; color: var(--tx2); padding: 8px 10px; font-size: 12px; cursor: pointer; font-family: inherit; }
.wrsearch:hover { border-color: var(--ac2); color: var(--ac2); background: color-mix(in srgb, var(--ac) 10%, transparent); }
.wrecent-fab { position: absolute; right: 0; top: 50%; transform: translateY(-50%); width: 16px; height: 46px; display: inline-flex; align-items: center; justify-content: center; padding: 0; background: color-mix(in srgb, var(--bg2) 80%, transparent); border: 1px solid color-mix(in srgb, var(--bd) 60%, transparent); border-right: none; border-radius: 999px 0 0 999px; color: var(--tx4); cursor: pointer; transition: color .15s, border-color .15s, background .15s; }
.wrecent-fab:hover { color: var(--ac2); border-color: var(--ac2); }
.wrecent-fab svg { width: 10px; height: 10px; }
@media (max-width: 1040px) {
  .wlayout { gap: 24px; }
  .welcome { padding-right: 348px; }
  .wrecent { width: 320px; }
}
@media (max-width: 900px) {
  .welcome { padding-right: 28px; }
  .wlayout { flex-direction: column; align-items: center; }
  .wrecent { position: static; width: 100%; max-width: 760px; max-height: 320px; border-radius: 16px; margin-top: 8px; }
}
@media (max-width: 640px) {
  .wrow { flex-direction: column; }
}
</style>
