import { ref } from 'vue';
import { useUpgrade, clearUpgrade, type UpgradeInfo } from './useUpgrade';
import { setAutoCheckUpgrade, setUpgradeAsked } from './upgradePrefs';
import { t } from './i18n';

const { upgrade, loading, checkNow } = useUpgrade();

export const checkOpen = ref(false);
export const checkResult = ref<UpgradeInfo | null>(null);
export const checkErr = ref('');
export const checking = loading;

export async function openUpdateCheck(): Promise<void> {
  checkOpen.value = true;
  checkErr.value = '';
  checkResult.value = null;
  try {
    await checkNow();
    checkResult.value = upgrade.value;
    if (!upgrade.value?.ok) checkErr.value = upgrade.value?.error || t('upgrade.failed');
  } catch (e: any) {
    checkErr.value = String(e?.message || e);
  }
}

export function closeUpdateCheck(): void {
  checkOpen.value = false;
}

export function disableAutoCheck(): void {
  setAutoCheckUpgrade(false);
  setUpgradeAsked(true);
  clearUpgrade();
  checkOpen.value = false;
}
