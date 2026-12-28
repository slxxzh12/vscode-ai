// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import ChannelsView from './ChannelsView.vue';

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

function channelConfig() {
  return {
    accessMode: 'all',
    whitelist: [],
    bindings: [],
    conversations: [],
    workDir: '',
    defaultAgent: '',
    channels: [
      {
        id: 'dingtalk',
        title: 'DingTalk',
        hint: '',
        fields: [
          { key: 'appKey', label: 'AppKey', dataField: 'dt-app-key' },
          { key: 'appSecret', label: 'AppSecret', dataField: 'dt-app-secret', secret: true },
        ],
        configJson: false,
        enabled: true,
        pluginPath: '',
        config: { appKey: 'key-1' },
        secretsSet: { appSecret: true },
        meta: {},
      },
      {
        id: 'email',
        title: 'Email',
        hint: '',
        fields: [
          {
            key: 'provider',
            label: 'Provider',
            dataField: 'email-provider',
            options: [
              { value: 'qq', label: 'QQ' },
              { value: '163', label: '163' },
              { value: '126', label: '126' },
            ],
          },
          { key: 'qqMailbox', label: 'QQ mailbox', dataField: 'email-qq-mailbox' },
          { key: 'qqAuthCode', label: 'QQ auth code', dataField: 'email-qq-auth-code', secret: true },
          { key: '163Mailbox', label: '163 mailbox', dataField: 'email-163-mailbox' },
          { key: '163AuthCode', label: '163 auth code', dataField: 'email-163-auth-code', secret: true },
          { key: '126Mailbox', label: '126 mailbox', dataField: 'email-126-mailbox' },
          { key: '126AuthCode', label: '126 auth code', dataField: 'email-126-auth-code', secret: true },
        ],
        configJson: false,
        enabled: true,
        pluginPath: '',
        config: { provider: 'qq', qqMailbox: 'me@qq.com' },
        secretsSet: { qqAuthCode: true },
        meta: {},
      },
    ],
    status: { started: true, channels: {} },
    logs: [],
  };
}

function mockFetch() {
  const posts: any[] = [];
  const fn = vi.fn(async (url: string, init?: any) => {
    const u = String(url);
    if (u.startsWith('/api/channels/config') && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body || '{}')));
      return ok(channelConfig());
    }
    if (u.startsWith('/api/channels/config')) return ok(channelConfig());
    if (u.startsWith('/api/channels/status')) return ok({ status: { started: true, channels: {} }, logs: [] });
    if (u.startsWith('/api/channels/messages')) return ok({ messages: [] });
    if (u.startsWith('/api/channels/projects')) return ok({ projects: [] });
    if (u.startsWith('/api/agents')) return ok({ agents: [] });
    if (u.startsWith('/api/projects')) return ok({ projects: [] });
    return ok({});
  });
  vi.stubGlobal('fetch', fn);
  return { fn, posts };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('ChannelsView 密钥展示', () => {
  it('已保存的邮箱授权码和钉钉 AppSecret 用星号展示，聚焦编辑时不暴露明文', async () => {
    mockFetch();
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const dt = w.find('[data-field="dt-app-secret"]');
    expect((dt.element as HTMLInputElement).value).toBe('******');
    expect((dt.element as HTMLInputElement).type).toBe('text');

    const mail = w.find('[data-field="email-qq-auth-code"]');
    expect((mail.element as HTMLInputElement).value).toBe('******');
    expect((mail.element as HTMLInputElement).type).toBe('text');

    await dt.trigger('focus');
    await flushPromises();
    const dtFocus = w.find('[data-field="dt-app-secret"]');
    expect((dtFocus.element as HTMLInputElement).value).toBe('******');
    expect((dtFocus.element as HTMLInputElement).type).toBe('password');

    await dtFocus.trigger('blur');
    await flushPromises();
    const dtBlur = w.find('[data-field="dt-app-secret"]');
    expect((dtBlur.element as HTMLInputElement).type).toBe('text');
    expect((dtBlur.element as HTMLInputElement).value).toBe('******');

    await mail.trigger('focus');
    await flushPromises();
    const mailFocus = w.find('[data-field="email-qq-auth-code"]');
    expect((mailFocus.element as HTMLInputElement).value).toBe('******');
    expect((mailFocus.element as HTMLInputElement).type).toBe('password');
    await mailFocus.trigger('blur');
    await flushPromises();
    expect((w.find('[data-field="email-qq-auth-code"]').element as HTMLInputElement).type).toBe('text');

    w.unmount();
  });

  it('保存时跳过星号占位，但提交新输入的密钥', async () => {
    const { posts } = mockFetch();
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();

    const saveBtn = w.find('.cv-actions .el-button--primary');
    await saveBtn.trigger('click');
    await flushPromises();

    expect(posts.length).toBe(1);
    const ding = posts[0].channels.find((c: any) => c.id === 'dingtalk');
    expect(ding.config.appKey).toBe('key-1');
    expect('appSecret' in ding.config).toBe(false);
    const mail = posts[0].channels.find((c: any) => c.id === 'email');
    expect(mail.config.qqMailbox).toBe('me@qq.com');
    expect('qqAuthCode' in mail.config).toBe(false);

    const dt = w.find('[data-field="dt-app-secret"]');
    await dt.trigger('focus');
    await flushPromises();
    await w.find('[data-field="dt-app-secret"]').setValue('new-app-secret');

    const mailInput = w.find('[data-field="email-qq-auth-code"]');
    await mailInput.trigger('focus');
    await flushPromises();
    await w.find('[data-field="email-qq-auth-code"]').setValue('new-auth-code');

    await saveBtn.trigger('click');
    await flushPromises();

    expect(posts.length).toBe(2);
    const ding2 = posts[1].channels.find((c: any) => c.id === 'dingtalk');
    expect(ding2.config.appSecret).toBe('new-app-secret');
    const mail2 = posts[1].channels.find((c: any) => c.id === 'email');
    expect(mail2.config.qqAuthCode).toBe('new-auth-code');

    w.unmount();
  });
});
