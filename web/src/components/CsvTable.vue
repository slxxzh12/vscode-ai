<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { parseCsv } from '../csv';
import { t } from '../i18n';

const props = defineProps<{ text: string }>();
const PAGE_SIZE = 200;
const displayLimit = ref(PAGE_SIZE);
const tableRef = ref<any>(null);
const parsed = computed(() => parseCsv(props.text));
const headers = computed(() => parsed.value.headers);
const rows = computed(() => parsed.value.rows);

type SortOrder = 'ascending' | 'descending';
const sort = ref<{ col: number; order: SortOrder } | null>(null);
const colFilters = reactive<Record<number, string>>({});

function cmp(a: string, b: string): number {
  const sa = a.trim();
  const sb = b.trim();
  const na = Number(sa.replace(/,/g, ''));
  const nb = Number(sb.replace(/,/g, ''));
  if (sa && sb && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}
function headerLabel(h: string, i: number): string {
  return h || `${t('fp.csv.column')} ${i + 1}`;
}
function hasColFilter(i: number): boolean {
  return !!String(colFilters[i] || '').trim();
}
function toggleSort(i: number) {
  if (sort.value?.col === i) {
    sort.value = sort.value.order === 'ascending' ? { col: i, order: 'descending' } : null;
  } else {
    sort.value = { col: i, order: 'ascending' };
  }
  resetView();
}
function onHeaderClick(column: { property?: string }, event?: MouseEvent) {
  const target = event?.target as HTMLElement | null;
  if (target?.closest?.('.csv-th-filter')) return;
  const m = /^c(\d+)$/.exec(String(column?.property || ''));
  if (m) toggleSort(Number(m[1]));
}

const viewRows = computed(() => {
  let out = rows.value;
  const activeCols = Object.entries(colFilters)
    .map(([key, value]) => [Number(key), String(value || '').trim().toLowerCase()] as const)
    .filter(([, keyword]) => !!keyword);
  if (activeCols.length) {
    out = out.filter((row) => activeCols.every(([col, keyword]) => String(row[col] ?? '').toLowerCase().includes(keyword)));
  }
  if (sort.value) {
    const { col, order } = sort.value;
    out = out.slice().sort((a, b) => cmp(a[col] ?? '', b[col] ?? '') * (order === 'descending' ? -1 : 1));
  }
  return out;
});
const total = computed(() => viewRows.value.length);
const hasMore = computed(() => displayLimit.value < total.value);
const pageRows = computed(() => {
  const limit = displayLimit.value;
  return viewRows.value.slice(0, limit).map((r) => {
    const o: Record<string, string> = {};
    headers.value.forEach((_, i) => { o[`c${i}`] = r[i] ?? ''; });
    return o;
  });
});
function resetView() {
  displayLimit.value = PAGE_SIZE;
  const root = tableRef.value?.$el as HTMLElement | undefined;
  const wrap = root?.querySelector('.el-scrollbar__wrap') as HTMLElement | null;
  if (wrap) wrap.scrollTop = 0;
}
function loadMore() {
  if (!hasMore.value) return;
  displayLimit.value = Math.min(total.value, displayLimit.value + PAGE_SIZE);
}
function onTableScroll(e: Event) {
  const el = e.target as HTMLElement | null;
  if (!el || el.scrollHeight <= el.clientHeight) return;
  if (el.scrollHeight - el.scrollTop - el.clientHeight <= 120) loadMore();
}
onMounted(() => {
  const root = tableRef.value?.$el as HTMLElement | undefined;
  root?.addEventListener('scroll', onTableScroll, true);
});
onBeforeUnmount(() => {
  const root = tableRef.value?.$el as HTMLElement | undefined;
  root?.removeEventListener('scroll', onTableScroll, true);
});

watch(colFilters, () => { resetView(); }, { deep: true });
watch(() => props.text, () => {
  sort.value = null;
  for (const key of Object.keys(colFilters)) delete colFilters[Number(key)];
  resetView();
});
</script>

<template>
  <div class="csv">
    <div class="csv-bar">
      <span class="csv-sum">{{ $t('fp.csv.summary', { rows: total, cols: headers.length }) }}</span>
      <span v-if="hasMore" class="csv-more">{{ $t('fp.csv.scroll_more') }}</span>
    </div>
    <el-table
      v-if="headers.length"
      ref="tableRef"
      :data="pageRows"
      stripe
      border
      size="small"
      height="100%"
      class="csv-table"
      :empty-text="$t('fp.csv.empty')"
      @header-click="onHeaderClick"
    >
      <el-table-column
        v-for="(h, i) in headers"
        :key="i"
        :prop="`c${i}`"
        min-width="140"
        show-overflow-tooltip
      >
        <template #header>
          <div class="csv-th">
            <span class="csv-th-label" :class="{ on: sort?.col === i }" :title="headerLabel(h, i)">
              <span class="csv-th-text">{{ headerLabel(h, i) }}</span>
              <span v-if="sort?.col === i" class="csv-th-sort">{{ sort.order === 'ascending' ? '▲' : '▼' }}</span>
            </span>
            <el-popover trigger="click" :width="230" placement="bottom-start" :show-after="0">
              <template #reference>
                <button
                  type="button"
                  class="csv-th-filter"
                  :class="{ on: hasColFilter(i) }"
                  :title="$t('fp.csv.filter_col_hint')"
                  @click.stop
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                    <path d="M2 3h12l-4.5 5.2V12l-3 1.5V8.2L2 3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                  </svg>
                </button>
              </template>
              <div class="csv-fpop">
                <div class="csv-fpop-title">{{ headerLabel(h, i) }}</div>
                <el-input
                  v-model="colFilters[i]"
                  size="small"
                  clearable
                  :placeholder="$t('fp.csv.filter_ph')"
                />
              </div>
            </el-popover>
          </div>
        </template>
      </el-table-column>
    </el-table>
    <div v-else class="csv-empty">{{ $t('fp.csv.empty') }}</div>
  </div>
</template>

<style scoped>
.csv { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; box-sizing: border-box; }
.csv-bar { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.csv-sum { color: var(--tx3); font-size: 12px; }
.csv-more { color: var(--tx4); font-size: 12px; }
.csv-table { flex: 1; min-height: 0; }
.csv-th { display: flex; align-items: center; gap: 4px; min-width: 0; width: 100%; cursor: pointer; user-select: none; }
.csv-th-label { display: inline-flex; align-items: center; gap: 2px; min-width: 0; }
.csv-th-label.on { color: var(--ac2); }
.csv-th-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.csv-th-sort { flex: none; font-size: 10px; opacity: .85; }
.csv-th-filter { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: none; background: transparent; color: var(--tx4); cursor: pointer; border-radius: 3px; }
.csv-th-filter:hover { color: var(--ac2); background: var(--bg4); }
.csv-th-filter.on { color: var(--ac2); background: var(--bg4); }
.csv-fpop { display: flex; flex-direction: column; gap: 6px; }
.csv-fpop-title { color: var(--tx2); font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.csv-empty { color: var(--tx5); font-size: 12px; padding: 20px; text-align: center; }
</style>
