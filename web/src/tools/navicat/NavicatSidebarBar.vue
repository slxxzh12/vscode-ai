<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { copyText } from '../../clipboard';
import { t } from '../../i18n';
import { useNavicatWorkbench } from './useNavicatWorkbench';

const { openNew, createFolder, openExport, exporting, lastConnStr, folders, removeFolder } = useNavicatWorkbench();
const diskDlg = ref(false);
const diskName = ref('');
const disks = computed(() => folders.value.filter((f) => f.kind === 'disk'));
function copyLast() { if (lastConnStr.value) void copyText(lastConnStr.value); }
async function newFolder() {
  const name = window.prompt(t('nv.folder_prompt'));
  if (!name || !name.trim()) return;
  await createFolder(name.trim());
}
async function addDisk() {
  const name = diskName.value.trim();
  if (!name) return;
  try { await createFolder(name, '', 'disk'); diskName.value = ''; }
  catch (e) { ElMessage.error((e as Error).message); }
}
async function delDisk(id?: string) {
  if (!id) return;
  try { await removeFolder(id); }
  catch (e) { ElMessage.error((e as Error).message); }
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
    <button class="nvsb-config" @click="diskDlg = true">{{ $t('nv.disk_config') }}</button>
    <button class="nvsb-export" :disabled="exporting" @click="openExport">{{ $t('nv.export_data') }}</button>
    <el-dialog v-model="diskDlg" :title="$t('nv.disk_config_title')" width="460px" class="nvsb-disk-dlg">
      <div class="nvsb-disk-addrow">
        <el-input v-model="diskName" size="small" class="nvsb-disk-input"
                  :placeholder="$t('nv.disk_name_ph')" @keydown.enter="addDisk" />
        <el-button type="primary" size="small" class="nvsb-disk-add" @click="addDisk">{{ $t('nv.disk_add') }}</el-button>
      </div>
      <el-table v-if="disks.length" :data="disks" size="small" class="nvsb-disk-list">
        <el-table-column prop="name" :label="$t('nv.name')" />
        <el-table-column width="90">
          <template #default="{ row }">
            <el-button link type="danger" size="small" class="nvsb-disk-del" @click="delDisk(row.id)">{{ $t('nv.delete') }}</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-else class="nvsb-disk-empty">{{ $t('nv.disk_empty') }}</div>
    </el-dialog>
  </div>
</template>

<style scoped>
.nvsb { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 0 2px 6px; flex: none; }
.nvsb-last { flex: 1 1 100%; display: flex; align-items: center; gap: 6px; padding: 4px 6px; background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; cursor: pointer; min-width: 0; }
.nvsb-last:hover { border-color: var(--ac2); }
.nvsb-last-lbl { flex: none; color: var(--tx4); font-size: 11px; }
.nvsb-last-str { flex: 1; min-width: 0; color: var(--tx2); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nvsb-new, .nvsb-folder, .nvsb-config, .nvsb-export { flex: 1 1 auto; min-width: 0; background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; cursor: pointer; font-size: 12px; white-space: nowrap; }
.nvsb-new:hover, .nvsb-folder:hover, .nvsb-config:hover, .nvsb-export:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.nvsb-export:disabled { opacity: .55; cursor: default; }
.nvsb-disk-addrow { display: flex; gap: 8px; align-items: center; margin-bottom: 10px; }
.nvsb-disk-input { flex: 1; }
.nvsb-disk-empty { color: var(--tx4); font-size: 12px; padding: 10px 2px; text-align: center; }
</style>
