import { ref } from 'vue';
import { ElMessageBox } from 'element-plus';
import { t } from './i18n';

// 统一「退出/关机」流程（设置页退出与右上角关机共用同一入口）：
// 先弹确认，再请求后端 /api/server/quit——后端会先结束所有 Agent 会话并杀掉本机
// 全部 opencode 进程，然后退出服务；前端在等待退出期间保持 quitting 状态（按钮 loading）。
export function useServerQuit() {
  const quitting = ref(false);
  async function quitAll() {
    if (quitting.value) return;
    try {
      await ElMessageBox.confirm(
        t('term.quit_confirm'),
        t('term.quit_title'),
        { type: 'warning', confirmButtonText: t('term.quit_confirm_btn'), cancelButtonText: t('common.cancel') },
      );
    } catch { return; }
    quitting.value = true;
    try { await fetch('/api/server/quit', { method: 'POST' }); } catch { /* 服务可能已退出 */ }
    setTimeout(() => { quitting.value = false; }, 3000);
  }
  return { quitting, quitAll };
}
