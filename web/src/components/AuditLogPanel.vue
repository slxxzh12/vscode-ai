<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../i18n';

interface AuditEntry {
  ts: number; actor?: { employeeId?: string; username?: string; name?: string; via?: string };
  ip?: string; action?: string; target?: { type?: string; id?: string; name?: string };
  result?: string; error?: string; status?: number;
}

const logs = ref<AuditEntry[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const actor = ref('');
const action = ref('');
const loading = ref(false);
const error = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

function fmtTime(ms: number): string {
  if (!ms) return '-';
  try { return new Date(ms).toLocaleString(); } catch { return '-'; }
}
function actorText(a: AuditEntry['actor']): string {
  if (!a) return '-';
  const emp = String(a.employeeId || '').trim();
  const un = String(a.username || '').trim();
  const nm = String(a.name || '').trim();
  const who = [emp || un || nm, emp && un && un !== emp ? un : ''].filter(Boolean).join(' · ');
  const viaKey = a.via ? `audit.via.${a.via}` : '';
  const via = viaKey ? t(viaKey) : '';
  const label = via && via !== viaKey ? via : String(a.via || '');
  return label ? `${who || '-'} (${label})` : (who || '-');
}
async function load() {
  loading.value = true;
  try {
    const q = new URLSearchParams();
    q.set('page', String(page.value));
    q.set('pageSize', String(pageSize.value));
    if (actor.value.trim()) q.set('actor', actor.value.trim());
    if (action.value.trim()) q.set('action', action.value.trim());
    const res = await fetch(`/api/audit/logs?${q.toString()}`);
    if (!res.ok) throw new Error(`http-${res.status}`);
    const d = await res.json();
    logs.value = Array.isArray(d?.logs) ? d.logs : [];
    total.value = Number(d?.total) || 0;
    error.value = '';
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    loading.value = false;
  }
}
function search() { page.value = 1; void load(); }
function onPage(p: number) { page.value = p; void load(); }
function onSize(s: number) { pageSize.value = s; page.value = 1; void load(); }

onMounted(() => { void load(); timer = setInterval(() => { void load(); }, 5000); });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });
</script>

<template>
  <div class="auditpanel" :aria-label="$t('audit.title')">
    <div class="audit-head">
      <span class="audit-title">{{ $t('audit.title') }}</span>
      <input v-model="actor" class="audit-input" :placeholder="$t('audit.filter.actor')" @keydown.enter="search" />
      <input v-model="action" class="audit-input" :placeholder="$t('audit.filter.action')" @keydown.enter="search" />
      <button type="button" class="audit-btn" @click="search">{{ $t('common.search') }}</button>
      <button type="button" class="audit-btn" @click="load">{{ $t('audit.refresh') }}</button>
    </div>
    <div v-if="error" class="audit-err">{{ error }}</div>
    <el-table :data="logs" size="small" border :empty-text="$t('audit.empty')" v-loading="loading">
      <el-table-column :label="$t('audit.col.time')" width="170">
        <template #default="scope">{{ fmtTime(scope?.row?.ts || 0) }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.actor')" min-width="150">
        <template #default="scope">{{ actorText(scope?.row?.actor) }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.ip')" width="120">
        <template #default="scope">{{ scope?.row?.ip || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.action')" min-width="220" show-overflow-tooltip>
        <template #default="scope">{{ scope?.row?.action || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.target')" min-width="160" show-overflow-tooltip>
        <template #default="scope">{{ scope?.row?.target?.name || scope?.row?.target?.id || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('audit.col.result')" width="130">
        <template #default="scope">
          <span :class="scope?.row?.result === 'ok' ? 'audit-ok' : 'audit-bad'">
            {{ scope?.row?.result === 'ok' ? $t('audit.ok') : $t('audit.error') }}
          </span>
          <span v-if="scope?.row?.error" class="audit-errtext"> · {{ scope.row.error }}</span>
        </template>
      </el-table-column>
    </el-table>
    <div class="audit-pager">
      <el-pagination
        small background layout="total, sizes, prev, pager, next"
        :total="total" :current-page="page" :page-size="pageSize" :page-sizes="[20, 50, 100]"
        @current-change="onPage" @size-change="onSize"
      />
    </div>
  </div>
</template>

<style scoped>
.auditpanel { margin-top: 14px; padding: 10px 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); }
.audit-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
.audit-title { font-size: 13px; font-weight: 600; color: var(--tx1); margin-right: 6px; }
.audit-input { background: var(--bg1); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 6px; font: inherit; font-size: 12px; width: 150px; }
.audit-btn { background: var(--bg4); color: var(--ac2); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 8px; font-size: 12px; cursor: pointer; }
.audit-ok { color: var(--ok, #3fb950); }
.audit-bad { color: var(--err); }
.audit-err { color: var(--err); font-size: 12px; margin-bottom: 6px; }
.audit-errtext { color: var(--tx4); font-size: 11px; }
.audit-pager { display: flex; justify-content: flex-end; margin-top: 8px; }
</style>
