import { ref } from 'vue';
import { useAuth, type AuthUser } from './useAuth';

const api = useAuth();
export const authUsers = ref<AuthUser[]>([]);
export const authUsersLoading = ref(false);
export const authUsersMigratedNotice = ref(false);

let loadSeq = 0;

export async function loadAuthUsers() {
  const seq = ++loadSeq;
  authUsersLoading.value = true;
  try {
    const res = await api.list();
    if (seq !== loadSeq) return;
    authUsers.value = Array.isArray(res.users) ? res.users : [];
    if (res.migrated) authUsersMigratedNotice.value = true;
  } finally {
    if (seq === loadSeq) authUsersLoading.value = false;
  }
}

export function useAuthUsers() {
  return {
    users: authUsers,
    loading: authUsersLoading,
    migratedNotice: authUsersMigratedNotice,
    load: loadAuthUsers,
  };
}
