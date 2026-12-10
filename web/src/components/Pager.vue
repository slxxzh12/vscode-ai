<script setup lang="ts">
const props = withDefaults(defineProps<{ total: number; page: number; pageSize: number; pageSizes?: number[] }>(), {
  pageSizes: () => [50, 100, 200, 1000],
});
const emit = defineEmits<{ (e: 'update:page', v: number): void; (e: 'update:page-size', v: number): void }>();

function onPage(p: number) {
  if (p !== props.page) emit('update:page', p);
}
function onSize(s: number) {
  if (s !== props.pageSize) emit('update:page-size', s);
}
</script>

<template>
  <div class="pager">
    <el-pagination
      background
      size="small"
      layout="total, sizes, prev, pager, next"
      :total="total"
      :current-page="page"
      :page-size="pageSize"
      :page-sizes="pageSizes"
      @current-change="onPage"
      @size-change="onSize"
    />
  </div>
</template>

<style scoped>
.pager { display: flex; justify-content: flex-end; padding: 8px 4px; }
</style>
