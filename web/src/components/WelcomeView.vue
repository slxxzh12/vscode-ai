<script setup lang="ts">
import { computed, ref } from 'vue';
import { groupMiniTools, type ToolId } from '../tools/catalog';
import type { RecentSession } from '../recentSessions';

const props = withDefaults(defineProps<{ sessions?: RecentSession[] }>(), { sessions: () => [] });

const RECENT_PAGE = 12;
const recentLimit = ref(RECENT_PAGE);
const shownSessions = computed(() => props.sessions.slice(0, recentLimit.value));
function onMore() {
  if (recentLimit.value < props.sessions.length) recentLimit.value += RECENT_PAGE;
  else emit('open-all-sessions');
}
const recentOpen = ref(true);
function closeRecent() {
  recentOpen.value = false;
}
const emit = defineEmits<{
  (e: 'new-agent'): void;
  (e: 'add-directory'): void;
  (e: 'open-tool', id: ToolId): void;
  (e: 'open-session', session: RecentSession): void;
  (e: 'open-all-sessions'): void;
}>();
const GROUPS = groupMiniTools();
const ROWS = (() => {
  const inline = GROUPS.filter((g) => g.id === 'data' || g.id === 'ops');
  const rest = GROUPS.filter((g) => g.id !== 'data' && g.id !== 'ops');
  return inline.length > 1 ? rest.map((g) => [g]).concat([inline]) : GROUPS.map((g) => [g]);
})();

function pad(n: number): string { return String(n).padStart(2, '0'); }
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
function shortCwd(p: string): string {
  const parts = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) return '';
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : parts.join('/');
}
</script>

<template>
  <div class="welcome">
    <div class="wlayout">
      <div class="winner">
        <div class="whero">
          <div class="wbrand">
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
            <div class="wbrandname">{{ $t('brand.title') }}</div>
          </div>
          <div class="wtitle">{{ $t('welcome.title') }}</div>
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
          </div>
        </div>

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

    <aside v-if="recentOpen" class="wrecent">
      <div class="wrhead">
        <span class="wrtitle">{{ $t('welcome.recent_title') }}</span>
        <span class="wrcount">{{ shownSessions.length }}</span>
        <button class="wrclose" :title="$t('welcome.recent_close')" :aria-label="$t('welcome.recent_close')" @click="closeRecent">×</button>
      </div>
      <div v-if="!shownSessions.length" class="wrempty">{{ $t('welcome.recent_empty') }}</div>
      <div v-else class="wrlist">
        <button v-for="s in shownSessions" :key="s.id" class="wrrow" :title="s.name" @click="emit('open-session', s)">
          <span class="wrdot" :class="{ on: s.running }" />
          <span class="wrbody">
            <span class="wrname">{{ s.name }}</span>
            <span class="wrmeta">
              <span v-if="s.cwd" class="wrcwd" :title="s.cwd">{{ shortCwd(s.cwd) }}</span>
              <span class="wrtime">{{ fmtTime(s.updatedAt) }}</span>
            </span>
          </span>
        </button>
      </div>
      <button class="wrmore" @click="onMore">{{ $t('welcome.recent_more') }}</button>
    </aside>
  </div>
</template>
<style scoped>
.welcome { position: absolute; inset: 0; z-index: 4; background: radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--ac) 8%, transparent), transparent 55%), var(--bg1); color: var(--tx); overflow: auto; display: flex; flex-direction: column; align-items: center; padding: 32px 408px 32px 28px; box-sizing: border-box; font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif; }
.wlayout { margin: auto; width: 100%; max-width: 1180px; display: flex; align-items: flex-start; justify-content: center; gap: 36px; }
.winner { flex: 1; min-width: 0; max-width: 760px; display: flex; flex-direction: column; align-items: center; gap: 28px; }
.whero { display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; max-width: 640px; }
.wbrand { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.wlogo { width: 92px; height: 92px; }
.wbrandname { color: var(--tx1); font-size: 20px; font-weight: 700; letter-spacing: .5px; }
.wtitle { color: var(--tx1); font-size: 24px; font-weight: 700; }
.wsub { color: var(--tx3); font-size: 13px; line-height: 1.6; }
.wactions { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 8px; }
.wprimary { display: flex; align-items: center; gap: 14px; background: var(--ac); color: var(--onac); border: none; border-radius: 12px; padding: 14px 26px; cursor: pointer; }
.wprimary:hover { filter: brightness(1.08); }
.wsecondary { background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); }
.wsecondary:hover { border-color: var(--ac2); color: var(--ac2); filter: none; }
.wplus { font-size: 28px; line-height: 1; }
.wtext { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
.wmain { font-size: 17px; font-weight: 600; }
.whint { font-size: 12px; opacity: .85; }
.wtools { width: 100%; max-width: 760px; }
.wthead { color: var(--tx1); font-size: 15px; font-weight: 600; margin-bottom: 4px; }
.wthint { color: var(--tx4); font-size: 12px; margin-bottom: 12px; }
.wrow { display: flex; align-items: flex-start; gap: 0 14px; margin-bottom: 14px; }
.wrow:last-child { margin-bottom: 0; }
.wgroup { min-width: 0; }
.wgtitle { color: var(--tx4); font-size: 12px; font-weight: 600; margin: 0 0 8px; }
.wgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
.tcard { display: flex; flex-direction: column; align-items: center; gap: 6px; background: var(--bg1); border: 1px solid var(--bd); color: var(--tx2); border-radius: 14px; padding: 18px 12px; cursor: pointer; text-align: center; }
.tcard:hover { border-color: var(--ac2); color: var(--ac2); }
.ticon { font-size: 30px; line-height: 1; }
.tname { font-size: 14px; font-weight: 600; }
.tdesc { color: var(--tx4); font-size: 12px; line-height: 1.4; }
.wrecent { position: absolute; top: 0; right: 0; bottom: 0; width: 380px; display: flex; flex-direction: column; background: linear-gradient(180deg, color-mix(in srgb, var(--bg2) 92%, var(--ac) 8%), var(--bg2) 140px); border: 1px solid var(--bd); border-right: none; border-radius: 14px 0 0 14px; padding: 14px; gap: 10px; box-sizing: border-box; box-shadow: 0 14px 34px rgba(0, 0, 0, .14); }
.wrhead { display: flex; align-items: center; gap: 8px; color: var(--tx1); font-size: 13px; font-weight: 600; padding: 2px 4px 2px; flex: none; }
.wrclose { margin-left: auto; width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; background: transparent; border: none; border-radius: 6px; color: var(--tx4); font-size: 16px; line-height: 1; cursor: pointer; }
.wrclose:hover { background: var(--bg3); color: var(--tx1); }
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
.wrdot.on { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent); }
.wrbody { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.wrname { font-size: 13px; font-weight: 600; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wrmeta { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--tx4); font-size: 11px; }
.wrcwd { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wrtime { flex: none; font-variant-numeric: tabular-nums; }
.wrmore { flex: none; width: 100%; background: transparent; border: 1px solid var(--bd); border-radius: 8px; color: var(--ac2); padding: 8px 10px; font-size: 12px; cursor: pointer; }
.wrmore:hover { border-color: var(--ac2); background: color-mix(in srgb, var(--ac) 10%, transparent); }
@media (max-width: 1040px) {
  .wlayout { gap: 24px; }
  .welcome { padding-right: 348px; }
  .wrecent { width: 320px; }
}
@media (max-width: 900px) {
  .welcome { padding-right: 28px; }
  .wlayout { flex-direction: column; align-items: center; }
  .wrecent { position: static; width: 100%; max-width: 760px; max-height: 320px; border-right: 1px solid var(--bd); border-radius: 16px; margin-top: 8px; }
}
@media (max-width: 640px) {
  .wrow { flex-direction: column; }
}
</style>
