<script setup lang="ts">
import { ref } from 'vue';
import { copyText } from '../../clipboard';
import { t } from '../../i18n';
import { useNavicatWorkbench } from './useNavicatWorkbench';

const { openNew, createFolder, openExport, exporting, lastConnStr } = useNavicatWorkbench();
function copyLast() { if (lastConnStr.value) void copyText(lastConnStr.value); }
async function newFolder() {
  const name = window.prompt(t('nv.folder_prompt'));
  if (!name || !name.trim()) return;
  await createFolder(name.trim());
}
</script>

<template>
  <div class="nvsb">
    <div v-if="lastConnStr" class="nvsb-last" :title="lastConnStr" @click="copyLast">
      <span class="nvsb-last-lbl">{{ $t('nv.last_conn') }}</span>
      <span class="nvsb-last-str">{{ lastConnStr }}</span>
    </div>
    <button class="nvsb-new" @click="openNew">＋ {{ $t('nv.new') }}</button>
    <button class="nvsb-folder" @click="newFolder">＋ {{ $t('nv.new_folder') }}</button>
    <button class="nvsb-export" :disabled="exporting" @click="openExport">{{ $t('nv.export_data') }}</button>
  </div>
</template>

<style scoped>
.nvsb { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 0 2px 6px; flex: none; }
.nvsb-last { flex: 1 1 100%; display: flex; align-items: center; gap: 6px; padding: 4px 6px; background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; cursor: pointer; min-width: 0; }
.nvsb-last:hover { border-color: var(--ac2); }
.nvsb-last-lbl { flex: none; color: var(--tx4); font-size: 11px; }
.nvsb-last-str { flex: 1; min-width: 0; color: var(--tx2); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nvsb-new, .nvsb-folder, .nvsb-export { flex: 1 1 auto; min-width: 0; background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; cursor: pointer; font-size: 12px; white-space: nowrap; }
.nvsb-new:hover, .nvsb-folder:hover, .nvsb-export:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.nvsb-export:disabled { opacity: .55; cursor: default; }
</style>
