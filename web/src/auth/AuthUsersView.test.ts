// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import Pager from '../components/Pager.vue';
import AuthUsersView from './AuthUsersView.vue';
import { t } from '../i18n';

function okJson(body: unknown) { return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response); }

const USER = {
  id: 'u1', employeeId: 'E1001', username: 'alice', name: 'Alice', enabled: true,
  exp: Math.floor(Date.now() / 1000) + 86400, revoked: false, createdAt: 1, updatedAt: 1,
  lastLoginAt: 0, uses: 2, lastRunAt: 0, hasToken: true,
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.restoreAllMocks();
  fetchMock = vi.fn((u: string, opt?: RequestInit) => {
    const s = String(u);
    if (s === '/api/server-mode/state') return okJson({ enabled: true });
    if (s === '/api/auth/users' && opt?.method === 'POST') {
      return okJson({ ok: true, user: USER, token: { id: 't1', employeeId: 'E1001', jti: 'j', iat: 1, exp: USER.exp, revoked: false, jwt: 'a.b.c', lastUsedAt: 0, uses: 0 } });
    }
    if (s === '/api/auth/users') return okJson({ users: [USER], migrated: true });
    if (s === '/api/auth/users/u1/token') return okJson({ ok: true, tokens: [{ id: 't1', employeeId: 'E1001', jti: 'j', iat: 1, exp: USER.exp, revoked: false, jwt: 'a.b.c', lastUsedAt: 0, uses: 0 }] });
    return okJson({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
});

describe('AuthUsersView', () => {
  it('展示用户、迁移提示与 token 复制入口', async () => {
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.text()).toContain('E1001');
    expect(w.text()).toContain('Alice');
    expect(w.find('.notice').exists()).toBe(true);
    w.unmount();
  });

  it('两个嵌入实例共用同一份用户数据，任一侧刷新后两边同步', async () => {
    let current = { ...USER };
    fetchMock.mockImplementation((u: string) => {
      const s = String(u);
      if (s === '/api/auth/users') return okJson({ users: [current], migrated: false });
      return okJson({ ok: true });
    });
    const w1 = mountC(AuthUsersView, { props: { embedded: true }, global: { plugins: [ElementPlus] } });
    const w2 = mountC(AuthUsersView, { props: { embedded: true }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w1.text()).toContain('Alice');
    expect(w2.text()).toContain('Alice');
    current = { ...USER, name: 'Bob' };
    await w1.find('[data-action="refresh-auth-users"]').trigger('click');
    await flushPromises();
    expect(w1.text()).toContain('Bob');
    expect(w2.text()).toContain('Bob');
    w1.unmount();
    w2.unmount();
  });

  it('用户在线时展示在线状态', async () => {
    fetchMock.mockImplementation((u: string) => {
      if (String(u) === '/api/auth/users') return okJson({ users: [{ ...USER, online: true, lastSeenAt: Date.now() }], migrated: false });
      return okJson({ ok: true });
    });
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.online-dot.on').exists()).toBe(true);
    expect(w.text()).toContain(t('auth.online'));
    w.unmount();
  });

  it('用户列表分页支持 50/100/200/1000 并默认按最后活跃倒序', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      ...USER,
      id: `u${i + 1}`,
      employeeId: `E${i + 1}`,
      name: `User${i + 1}`,
      username: `user${i + 1}`,
      lastSeenAt: (i + 1) * 1000,
      lastLoginAt: 0,
      lastRunAt: 0,
    }));
    fetchMock.mockImplementation((u: string) => {
      if (String(u) === '/api/auth/users') return okJson({ users: many, migrated: false });
      return okJson({ ok: true });
    });
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const pager = w.findComponent(Pager);
    expect(pager.props('pageSize')).toBe(50);
    expect(pager.props('pageSizes')).toEqual([50, 100, 200, 1000]);
    expect(w.findAll('.el-table__body .el-table__row').length).toBe(50);
    expect(w.findAll('.el-table__body .el-table__row')[0].find('.empid').text()).toBe('E120');

    pager.vm.$emit('update:page-size', 100);
    await flushPromises();
    expect(w.findComponent(Pager).props('pageSize')).toBe(100);
    expect(w.findAll('.el-table__body .el-table__row').length).toBe(100);

    const table = w.findComponent({ name: 'ElTable' });
    table.vm.$emit('sort-change', { prop: 'lastActiveAt', order: 'ascending' });
    await flushPromises();
    expect(w.findAll('.el-table__body .el-table__row')[0].find('.empid').text()).toBe('E1');
    w.unmount();
  });

  it('用户列表支持按姓名搜索', async () => {
    fetchMock.mockImplementation((u: string) => {
      if (String(u) === '/api/auth/users') {
        return okJson({ users: [USER, { ...USER, id: 'u2', employeeId: 'E1002', name: 'Bob', username: 'bob' }], migrated: false });
      }
      return okJson({ ok: true });
    });
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('.search input').setValue('Bob');
    await flushPromises();
    const rows = w.findAll('.el-table__body .el-table__row');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('E1002');
    w.unmount();
  });

  it('导出所有用户为 CSV（不受当前分页限制）', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      ...USER,
      id: `u${i + 1}`,
      employeeId: `E${i + 1}`,
      name: `User${i + 1}`,
      username: `user${i + 1}`,
      lastSeenAt: (i + 1) * 1000,
    }));
    fetchMock.mockImplementation((u: string) => {
      if (String(u) === '/api/auth/users') return okJson({ users: many, migrated: false });
      return okJson({ ok: true });
    });
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let captured: Blob | null = null;
    URL.createObjectURL = vi.fn((b: Blob) => { captured = b; return 'blob:test'; }) as any;
    URL.revokeObjectURL = vi.fn() as any;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('[data-action="export-auth-users"]').trigger('click');
    await flushPromises();
    expect(captured).toBeTruthy();
    const text = captured && typeof (captured as any).text === 'function' ? await (captured as any).text() : '';
    if (text) {
      expect(text).toContain('E1');
      expect(text).toContain('E120');
    }
    expect(clickSpy).toHaveBeenCalled();
    clickSpy.mockRestore();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    w.unmount();
  });

  it('用户列表在工号旁展示 IP:端口 与黑洞版本', async () => {
    fetchMock.mockImplementation((u: string) => {
      if (String(u) === '/api/auth/users') {
        return okJson({ users: [{ ...USER, host: '10.0.0.8', port: 33333, version: 'v20261225' }], migrated: false });
      }
      return okJson({ ok: true });
    });
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.text()).toContain('10.0.0.8:33333');
    expect(w.text()).toContain('v20261225');
    w.unmount();
  });

  it('提供 inviteBase 时展示邀请链接（含当前 JWT）', async () => {
    const w = mountC(AuthUsersView, { props: { inviteBase: 'http://10.0.0.5:22222' }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('[data-action="copy-auth-token"]').trigger('click');
    await flushPromises();
    const linkEl = w.find('textarea[data-field="invite-link-value"]');
    expect(linkEl.exists()).toBe(true);
    expect((linkEl.element as HTMLTextAreaElement).value).toBe('http://10.0.0.5:22222/?access=a.b.c');
    expect(w.find('[data-action="copy-auth-invite"]').exists()).toBe(true);
    w.unmount();
  });

  it('新增用户 POST /api/auth/users，并展示新 token 弹窗', async () => {
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('[data-action="add-auth-user"]').trigger('click');
    await flushPromises();
    await w.find('[data-field="employee-id"]').setValue('E1001');
    await w.find('[data-action="submit-auth-user"]').trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => String(c[0]) === '/api/auth/users' && (c[1] as RequestInit)?.method === 'POST');
    expect(post).toBeTruthy();
    expect(JSON.parse(String((post![1] as RequestInit).body)).employeeId).toBe('E1001');
    expect(w.find('[data-field="token-value"]').exists()).toBe(true);
    w.unmount();
  });

  it('新增用户弹窗用复选框勾选现有分组，默认群组必选锁定，并可直接新增分组且自动勾选', async () => {
    const DEF = t('auth.groups.default');
    let groups = ['研发部', '测试组'];
    fetchMock.mockImplementation((u: string, opt?: RequestInit) => {
      const s = String(u);
      if (s === '/api/server-mode/state') return okJson({ enabled: true });
      if (s === '/api/auth/groups' && opt?.method === 'POST') {
        const name = JSON.parse(String(opt.body)).name;
        if (!groups.some((g) => g.toLowerCase() === String(name).toLowerCase())) groups = [...groups, name];
        return okJson({ ok: true, group: name, groups: [DEF, ...groups], defaultGroup: DEF });
      }
      if (s === '/api/auth/groups') return okJson({ groups: [DEF, ...groups], defaultGroup: DEF });
      if (s === '/api/auth/users' && opt?.method === 'POST') {
        return okJson({ ok: true, user: USER, token: { id: 't1', employeeId: 'E1001', jti: 'j', iat: 1, exp: USER.exp, revoked: false, jwt: 'a.b.c', lastUsedAt: 0, uses: 0 } });
      }
      if (s === '/api/auth/users') return okJson({ users: [USER], migrated: false });
      return okJson({ ok: true });
    });
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('[data-action="add-auth-user"]').trigger('click');
    await flushPromises();
    expect(w.find('.authdialog .el-select').exists()).toBe(false);
    expect(w.findAll('.el-checkbox').length).toBe(3);
    const defCb = w.findAll('.el-checkbox').find((x) => x.text().includes(DEF));
    expect(defCb).toBeTruthy();
    const defInput = defCb!.find('input[type="checkbox"]').element as HTMLInputElement;
    expect(defInput.checked).toBe(true);
    expect(defInput.disabled).toBe(true);

    await w.find('[data-field="new-group"]').setValue('新分组');
    await w.find('[data-action="add-group"]').trigger('click');
    await flushPromises();
    const postGroup = fetchMock.mock.calls.find((c) => String(c[0]) === '/api/auth/groups' && (c[1] as RequestInit)?.method === 'POST');
    expect(postGroup).toBeTruthy();
    expect(JSON.parse(String((postGroup![1] as RequestInit).body)).name).toBe('新分组');
    const newCb = w.findAll('.el-checkbox').find((x) => x.text().includes('新分组'));
    expect(newCb).toBeTruthy();
    expect((newCb!.find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(true);

    const testCb = w.findAll('.el-checkbox').find((x) => x.text().includes('测试组'));
    await testCb!.find('input[type="checkbox"]').setValue(true);
    await w.find('[data-field="employee-id"]').setValue('E1001');
    await w.find('[data-action="submit-auth-user"]').trigger('click');
    await flushPromises();
    const postUser = fetchMock.mock.calls.find((c) => String(c[0]) === '/api/auth/users' && (c[1] as RequestInit)?.method === 'POST');
    expect(postUser).toBeTruthy();
    expect(JSON.parse(String((postUser![1] as RequestInit).body)).groups.sort()).toEqual([DEF, '新分组', '测试组'].sort());
    w.unmount();
  });

  it('Server 模式未开启时提示必须开启，并阻止新增用户', async () => {
    fetchMock.mockImplementation((u: string, opt?: RequestInit) => {
      const s = String(u);
      if (s === '/api/server-mode/state') return okJson({ enabled: false });
      if (s === '/api/auth/users' && opt?.method === 'POST') return okJson({ ok: true });
      if (s === '/api/auth/users') return okJson({ users: [USER], migrated: false });
      return okJson({ ok: true });
    });
    const w = mountC(AuthUsersView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const notice = w.find('[data-section="auth-server-mode-required"]');
    expect(notice.exists()).toBe(true);
    expect(notice.text()).toContain(t('auth.server_mode_required'));
    await w.find('[data-action="add-auth-user"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-field="employee-id"]').exists()).toBe(false);
    const post = fetchMock.mock.calls.find((c) => String(c[0]) === '/api/auth/users' && (c[1] as RequestInit)?.method === 'POST');
    expect(post).toBeFalsy();
    w.unmount();
  });
});
