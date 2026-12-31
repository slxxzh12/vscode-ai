<script setup lang="ts">
import { ref } from 'vue';

defineProps<{
  pipelines: { id: string; name: string; solutionDir?: string; remote?: { serverId: string; host: string; port: number } }[];
  activeId: string;
}>();

const emit = defineEmits<{
  (e: 'switch', id: string): void;
  (e: 'add'): void;
  (e: 'remove', id: string): void;
  (e: 'rename', payload: { id: string; name: string }): void;
}>();

const editingId = ref('');
const editingName = ref('');

function bindRenameInput(el: any) {
  if (!el) return;
  setTimeout(() => {
    try { el.focus(); el.select(); } catch { /* ignore */ }
  }, 0);
}

function startRename(p: { id: string; name: string }) {
  editingId.value = p.id;
  editingName.value = p.name;
}

function cancelRename() {
  editingId.value = '';
  editingName.value = '';
}

function commitRename(p: { id: string; name: string }) {
  if (editingId.value !== p.id) return;
  const next = editingName.value.trim();
  cancelRename();
  if (!next || next === p.name) return;
  emit('rename', { id: p.id, name: next });
}
</script>

<template>
  <div class="pipeline-tabs">
    <div v-for="p in pipelines" :key="p.id" class="ptab" :class="{ on: p.id === activeId, hasx: pipelines.length > 1, remote: !!p.remote }">
      <input v-if="editingId === p.id && !p.remote" :ref="bindRenameInput" v-model="editingName" class="ptab-edit"
        @click.stop @keydown.enter.prevent="commitRename(p)" @keydown.esc.prevent="cancelRename" @blur="commitRename(p)" />
      <button v-else type="button" class="ptab-name" :title="(p.remote ? p.name : $t('pipeline.tab_rename')) + (p.solutionDir ? ' · ' + p.solutionDir : '')"
        @click="emit('switch', p.id)" @dblclick.stop="!p.remote && startRename(p)">
        {{ p.name }}<span v-if="p.remote" class="ptab-srv">{{ p.remote.host }}:{{ p.remote.port }}</span>
      </button>
      <button v-if="pipelines.length > 1 && !p.remote" type="button" class="ptab-x" :title="$t('pipeline.tab_remove')" @click="emit('remove', p.id)">×</button>
    </div>
    <button type="button" class="ptab padd" :title="$t('pipeline.tab_add')" @click="emit('add')">＋</button>
  </div>
</template>

<style scoped>
.pipeline-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; border-bottom: 1px solid var(--bd); padding-bottom: 8px; }
.ptab { position: relative; display: inline-flex; align-items: center; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx3); border-radius: 4px; padding: 4px 10px; font-size: 12px; }
.ptab.hasx { padding-right: 20px; }
.ptab.on { background: var(--acc, #2563eb); border-color: var(--acc, #2563eb); color: #fff; }
.ptab-name { background: none; border: none; color: inherit; padding: 0; font-size: 12px; cursor: pointer; font-family: inherit; }
.ptab-edit { width: 120px; max-width: 40vw; background: rgba(255, 255, 255, .9); color: var(--tx1); border: 1px solid transparent; border-radius: 3px; padding: 0 4px; font-size: 12px; font-family: inherit; outline: none; }
.ptab:not(.on) .ptab-edit { background: var(--bg1); border-color: var(--acc, #2563eb); color: var(--tx); }
.ptab-x { position: absolute; top: 0; right: 0; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; background: none; border: none; color: inherit; padding: 0; font-size: 12px; line-height: 1; cursor: pointer; opacity: .6; border-radius: 0 4px 0 4px; }
.ptab-x:hover { opacity: 1; background: rgba(0, 0, 0, .15); }
.ptab.on .ptab-x:hover { background: rgba(255, 255, 255, .25); }
.ptab.padd { padding: 4px 10px; font-weight: 700; cursor: pointer; }
.ptab:hover { border-color: var(--acc, #2563eb); }
.ptab.remote { border-color: #d33; color: #e5484d; }
.ptab.remote.on { background: #d33; border-color: #d33; color: #fff; }
.ptab.remote:hover { border-color: #d33; }
.ptab-srv { margin-left: 6px; font-size: 11px; opacity: .85; }
</style>
