<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { t } from '../i18n';
import { pickFolderPath } from '../pickFolder';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';
import {
  listReviewMergeRules, saveReviewMergeRule, removeReviewMergeRule, scanReviewMerge, loadAgentOptions,
  type AgentOption, type ReviewMergeRule, type ReviewMergeRuleView,
} from '../reviewMergeApi';

const rules = ref<ReviewMergeRuleView[]>([]);
const agents = ref<AgentOption[]>([]);
const selectedId = ref('');
const draft = ref<ReviewMergeRule | null>(null);
const loading = ref(false);
const saving = ref(false);
const scanning = ref(false);
const removing = ref(false);
const errorText = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

const current = computed<ReviewMergeRuleView | null>(() => rules.value.find((r) => r.id === selectedId.value) || null);

function blankRule(): ReviewMergeRule {
  return {
    id: '',
    repoDir: '',
    branch: 'master',
    enabled: true,
    pollSec: 60,
    checks: { comments: true, conflict: true, review: true },
    reviewAgent: '',
    fixAgent: '',
  };
}

function pickDraft(r: ReviewMergeRuleView | null) {
  const d = r ? { ...r, checks: { ...r.checks } } : blankRule();
  draft.value = {
    id: String(d.id || ''),
    repoDir: String(d.repoDir || ''),
    branch: String(d.branch || 'master'),
    enabled: d.enabled !== false,
    pollSec: Number(d.pollSec) || 60,
    checks: { comments: d.checks?.comments !== false, conflict: d.checks?.conflict !== false, review: d.checks?.review !== false },
    reviewAgent: String(d.reviewAgent || ''),
    fixAgent: String(d.fixAgent || ''),
  };
}

function selectRule(id: string) {
  selectedId.value = id || '';
  pickDraft(rules.value.find((r) => r.id === selectedId.value) || null);
}

function newRule() {
  selectedId.value = '';
  pickDraft(null);
}

async function loadRules(keepDraft = false) {
  loading.value = true;
  try {
    const list = await listReviewMergeRules();
    rules.value = list;
    errorText.value = '';
    if (keepDraft && selectedId.value && list.some((r) => r.id === selectedId.value)) {
      const cur = list.find((r) => r.id === selectedId.value) || null;
      if (cur && draft.value) {
        draft.value = { ...draft.value };
      }
    }
  } catch (e: any) {
    errorText.value = String(e?.message || e);
  } finally {
    loading.value = false;
  }
}

async function loadAgents() {
  const r = await loadAgentOptions();
  agents.value = r.agents;
}

async function browseRepo() {
  if (!draft.value) return;
  try {
    const p = await pickFolderPath();
    if (p) draft.value.repoDir = p;
  } catch (e: any) {
    ElMessage.error(t('reviewMerge.pick_failed', { msg: String(e?.message || e) }));
  }
}

async function save() {
  if (!draft.value || saving.value) return;
  const repoDir = String(draft.value.repoDir || '').trim();
  if (!repoDir) {
    ElMessage.error(t('reviewMerge.repo_bad'));
    return;
  }
  saving.value = true;
  try {
    const input: Partial<ReviewMergeRule> = {
      ...(draft.value.id ? { id: draft.value.id } : {}),
      repoDir,
      branch: String(draft.value.branch || '').trim() || 'master',
      enabled: draft.value.enabled !== false,
      pollSec: Number(draft.value.pollSec) || 60,
      checks: { ...draft.value.checks },
      reviewAgent: draft.value.reviewAgent || '',
      fixAgent: draft.value.fixAgent || '',
    };
    const saved = await saveReviewMergeRule(input);
    await loadRules();
    selectRule(saved.id);
    ElMessage.success(t('reviewMerge.saved'));
  } catch (e: any) {
    const code = String(e?.message || e);
    ElMessage.error(t('reviewMerge.save_failed', { msg: code === 'bad-repo-dir' ? t('reviewMerge.repo_bad') : code }));
  } finally {
    saving.value = false;
  }
}

async function removeCurrent() {
  const cur = current.value;
  if (!cur || removing.value) return;
  try {
    await ElMessageBox.confirm(t('reviewMerge.remove_confirm'), t('reviewMerge.remove'), { type: 'warning' });
  } catch { return; }
  removing.value = true;
  try {
    await removeReviewMergeRule(cur.id);
    rules.value = rules.value.filter((r) => r.id !== cur.id);
    selectRule('');
    ElMessage.success(t('reviewMerge.removed'));
  } catch (e: any) {
    ElMessage.error(t('reviewMerge.remove_failed', { msg: String(e?.message || e) }));
  } finally {
    removing.value = false;
  }
}

async function scanNow() {
  if (scanning.value) return;
  scanning.value = true;
  try {
    await scanReviewMerge(current.value?.id || undefined);
    await loadRules();
    ElMessage.success(t('reviewMerge.scan_done'));
  } catch (e: any) {
    ElMessage.error(t('reviewMerge.scan_failed', { msg: String(e?.message || e) }));
  } finally {
    scanning.value = false;
  }
}

function fmtTime(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function kindText(kind: string): string {
  if (kind === 'review') return t('reviewMerge.kind_review');
  if (kind === 'conflict') return t('reviewMerge.kind_conflict');
  if (kind === 'comment') return t('reviewMerge.kind_comment');
  return kind;
}

function stateText(state: string): string {
  if (state === 'merged') return t('reviewMerge.state_merged');
  if (state === 'open') return t('reviewMerge.state_open');
  return state || '';
}

function openTask(row: any) {
  if (row?.taskId) requestSchedulerOpen({ taskId: String(row.taskId), ...(row.jobId ? { jobId: String(row.jobId) } : {}) });
  else if (row?.jobId) requestSchedulerOpen({ jobId: String(row.jobId) });
}

function recordJobId(row: any): string {
  return String(row?.jobId || '');
}

onMounted(() => {
  pickDraft(null);
  void loadAgents();
  void loadRules();
  timer = setInterval(() => { void loadRules(true); }, 5000);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  timer = null;
});
watch(() => rules.value.length, () => { /* keep selection */ });
</script>

<template>
  <div class="rmv">
    <div class="rmv-left">
      <div class="rmv-head">
        <span class="rmv-title">{{ t('reviewMerge.title') }}</span>
        <el-button size="small" type="primary" @click="newRule">{{ t('reviewMerge.add') }}</el-button>
      </div>
      <div v-if="errorText" class="rmv-err">{{ errorText }}</div>
      <div v-if="!rules.length && !loading" class="rmv-empty">{{ t('reviewMerge.empty') }}</div>
      <div v-for="r in rules" :key="r.id" class="rmv-item" :class="{ on: r.id === selectedId }" @click="selectRule(r.id)">
        <div class="rmv-item-main">
          <span class="rmv-item-name">{{ r.name || `${r.remote?.repo || r.repoDir.split(/[\\/]/).pop()}@${r.branch}` }}</span>
          <el-tag size="small" :type="r.enabled ? 'success' : 'info'">{{ r.enabled ? t('reviewMerge.enabled') : '—' }}</el-tag>
        </div>
        <div class="rmv-item-sub">{{ r.remote ? `${r.remote.provider} · ${r.remote.repoPath}` : (r.remoteError || t('reviewMerge.remote_none')) }}</div>
        <div class="rmv-item-sub">{{ r.state?.lastScanAt ? t('reviewMerge.last_scan', { time: fmtTime(r.state.lastScanAt) }) : t('reviewMerge.never_scan') }}</div>
      </div>
    </div>

    <div class="rmv-right">
      <div v-if="draft" class="rmv-form">
        <div class="rmv-row">
          <label class="rmv-label">{{ t('reviewMerge.repo') }}</label>
          <div class="rmv-field">
            <el-input v-model="draft.repoDir" :placeholder="t('reviewMerge.repo_ph')" clearable />
            <el-button @click="browseRepo">{{ t('reviewMerge.pick') }}</el-button>
          </div>
        </div>
        <div class="rmv-row">
          <label class="rmv-label">{{ t('reviewMerge.branch') }}</label>
          <div class="rmv-field">
            <el-input v-model="draft.branch" :placeholder="t('reviewMerge.branch_ph')" />
          </div>
        </div>
        <div class="rmv-row">
          <label class="rmv-label">{{ t('reviewMerge.enabled') }}</label>
          <div class="rmv-field">
            <el-switch v-model="draft.enabled" />
            <span class="rmv-spacer" />
            <label class="rmv-label">{{ t('reviewMerge.poll') }}</label>
            <el-input-number v-model="draft.pollSec" :min="10" :max="86400" :step="10" controls-position="right" />
          </div>
        </div>
        <div class="rmv-row">
          <label class="rmv-label">{{ t('reviewMerge.checks') }}</label>
          <div class="rmv-field rmv-checks">
            <el-checkbox v-model="draft.checks.comments">{{ t('reviewMerge.check_comments') }}</el-checkbox>
            <el-checkbox v-model="draft.checks.conflict">{{ t('reviewMerge.check_conflict') }}</el-checkbox>
            <el-checkbox v-model="draft.checks.review">{{ t('reviewMerge.check_review') }}</el-checkbox>
          </div>
        </div>
        <div class="rmv-row">
          <label class="rmv-label">{{ t('reviewMerge.review_agent') }}</label>
          <div class="rmv-field">
            <el-select v-model="draft.reviewAgent" clearable :placeholder="t('reviewMerge.agent_default')">
              <el-option :label="t('reviewMerge.agent_default')" value="" />
              <el-option v-for="a in agents" :key="a.id" :label="a.name ? `${a.name} (${a.id})` : a.id" :value="a.id" />
            </el-select>
          </div>
        </div>
        <div class="rmv-row">
          <label class="rmv-label">{{ t('reviewMerge.fix_agent') }}</label>
          <div class="rmv-field">
            <el-select v-model="draft.fixAgent" clearable :placeholder="t('reviewMerge.agent_default')">
              <el-option :label="t('reviewMerge.agent_default')" value="" />
              <el-option v-for="a in agents" :key="a.id" :label="a.name ? `${a.name} (${a.id})` : a.id" :value="a.id" />
            </el-select>
          </div>
        </div>
        <div class="rmv-actions">
          <el-button type="primary" :loading="saving" @click="save">{{ saving ? t('reviewMerge.saving') : t('reviewMerge.save') }}</el-button>
          <el-button :loading="scanning" @click="scanNow">{{ scanning ? t('reviewMerge.scanning') : t('reviewMerge.scan') }}</el-button>
          <el-button v-if="draft.id" type="danger" plain :loading="removing" @click="removeCurrent">{{ t('reviewMerge.remove') }}</el-button>
        </div>

        <div v-if="current" class="rmv-status">
          <div v-if="current.remote" class="rmv-line">
            <span class="rmv-label">{{ t('reviewMerge.remote') }}</span>
            <span>{{ current.remote.provider }} · {{ current.remote.host }}/{{ current.remote.repoPath }}</span>
          </div>
          <div v-else class="rmv-line rmv-err">
            {{ current.remoteError ? t('reviewMerge.remote_error', { msg: current.remoteError }) : t('reviewMerge.remote_none') }}
          </div>
          <div class="rmv-line">{{ current.state?.lastScanAt ? t('reviewMerge.last_scan', { time: fmtTime(current.state.lastScanAt) }) : t('reviewMerge.never_scan') }}</div>
          <div v-if="current.state?.lastError" class="rmv-line rmv-err">{{ t('reviewMerge.last_error', { msg: current.state.lastError }) }}</div>
        </div>

        <div class="rmv-records">
          <div class="rmv-subtitle">{{ t('reviewMerge.records') }}</div>
          <el-table v-if="current?.state?.records?.length" :data="current.state.records" size="small" max-height="320">
            <el-table-column :label="t('reviewMerge.rec_time')" width="150">
              <template #default="{ row }">{{ fmtTime(row.at) }}</template>
            </el-table-column>
            <el-table-column :label="t('reviewMerge.rec_kind')" width="110">
              <template #default="{ row }">{{ kindText(row.kind) }}</template>
            </el-table-column>
            <el-table-column :label="t('reviewMerge.rec_mr')" min-width="180">
              <template #default="{ row }">
                <a v-if="row.url" :href="row.url" target="_blank" rel="noopener">#{{ row.number }} {{ row.title || '' }}</a>
                <span v-else>#{{ row.number }} {{ row.title || '' }}</span>
              </template>
            </el-table-column>
            <el-table-column :label="t('reviewMerge.rec_state')" width="90">
              <template #default="{ row }">{{ stateText(row.state) }}</template>
            </el-table-column>
            <el-table-column :label="t('reviewMerge.rec_task')" min-width="150">
              <template #default="{ row }">
                <el-button v-if="row.taskId || row.jobId" link size="small" @click="openTask(row)">
                  {{ recordJobId(row) || t('reviewMerge.open_job') }}
                </el-button>
              </template>
            </el-table-column>
            <el-table-column :label="t('reviewMerge.rec_error')" min-width="140">
              <template #default="{ row }"><span class="rmv-err">{{ row.error || '' }}</span></template>
            </el-table-column>
          </el-table>
          <div v-else class="rmv-empty">{{ t('reviewMerge.no_records') }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rmv { display: flex; gap: 14px; padding: 10px; height: 100%; box-sizing: border-box; overflow: auto; }
.rmv-left { flex: 0 0 260px; display: flex; flex-direction: column; gap: 8px; min-height: 0; overflow: auto; }
.rmv-right { flex: 1; min-width: 0; min-height: 0; overflow: auto; }
.rmv-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.rmv-title { font-size: 14px; font-weight: 700; color: var(--tx1); }
.rmv-empty { color: var(--tx3); font-size: 12px; padding: 8px 0; }
.rmv-err { color: var(--err, #d33); font-size: 12px; }
.rmv-item { border: 1px solid var(--bd); border-radius: 8px; padding: 8px 10px; background: var(--bg2); cursor: pointer; display: flex; flex-direction: column; gap: 4px; }
.rmv-item.on { border-color: var(--ac2, var(--ac)); }
.rmv-item-main { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.rmv-item-name { font-size: 13px; font-weight: 600; color: var(--tx1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rmv-item-sub { font-size: 11px; color: var(--tx3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rmv-form { border: 1px solid var(--bd); border-radius: 8px; padding: 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 10px; }
.rmv-row { display: flex; gap: 10px; align-items: flex-start; }
.rmv-label { flex: 0 0 120px; font-size: 12px; color: var(--tx2); padding-top: 5px; }
.rmv-field { flex: 1; min-width: 0; display: flex; gap: 8px; align-items: center; }
.rmv-field .el-select { width: 220px; }
.rmv-checks { flex-wrap: wrap; }
.rmv-spacer { flex: 0 0 18px; }
.rmv-actions { display: flex; gap: 8px; align-items: center; }
.rmv-status { border-top: 1px dashed var(--bd); padding-top: 8px; display: flex; flex-direction: column; gap: 4px; }
.rmv-line { display: flex; gap: 10px; font-size: 12px; color: var(--tx2); }
.rmv-records { display: flex; flex-direction: column; gap: 6px; }
.rmv-subtitle { font-size: 13px; font-weight: 600; color: var(--tx1); }
</style>
