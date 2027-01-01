// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import ChannelsView from './ChannelsView.vue';
import { pendingSchedulerOpen, clearSchedulerOpen } from '../scheduler/schedulerIntent';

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

  it('对话气泡带头像：agent 左侧机器人头像，用户右侧手机图标头像', async () => {
    const cfg: any = {
      accessMode: 'all', whitelist: [], bindings: [], conversations: [], workDir: '', defaultAgent: '',
      channels: [{ id: 'js', title: 'JS', hint: '', fields: [], configJson: false, enabled: true, pluginPath: '', config: {}, secretsSet: {}, meta: {} }],
      status: { started: true, channels: {} }, logs: [],
    };
    const messages = [{
      id: 'm1', channel: 'js', userId: 'js-local', conversationId: 'js-default', conversationName: '默认会话',
      question: '你好', answer: '好的', sessionId: 's1', agentId: 'opencode', status: 'done', receivedAt: 1000, repliedAt: 2000,
    }];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/channels/config')) return ok(cfg);
      if (u.startsWith('/api/channels/status')) return ok({ status: { started: true, channels: {} }, logs: [] });
      if (u.startsWith('/api/channels/messages')) return ok({ messages });
      if (u.startsWith('/api/agents')) return ok({ agents: [] });
      if (u.startsWith('/api/projects')) return ok({ projects: [] });
      return ok({});
    }));
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const rows = w.findAll('.cv-chat-row');
    const userRow = rows.find((r) => r.classes().includes('user'));
    const botRow = rows.find((r) => r.classes().includes('assistant'));
    expect(userRow?.find('.cv-avatar-user svg').exists()).toBe(true);
    expect(botRow?.find('.cv-avatar-bot svg').exists()).toBe(true);
    w.unmount();
  });

  it('JS 聊天框按真实会话分 tab，展示服务端记录的外部接口消息', async () => {
    localStorage.setItem('df.channels.simChat.js', JSON.stringify([
      { id: 'legacy', role: 'user', text: '旧本地消息', ts: 1 },
    ]));
    const cfg: any = {
      accessMode: 'all', whitelist: [], bindings: [], conversations: [], workDir: '', defaultAgent: '',
      channels: [{ id: 'js', title: 'JS', hint: '', fields: [], configJson: false, enabled: true, pluginPath: '', config: {}, secretsSet: {}, meta: {} }],
      status: { started: true, channels: {} }, logs: [],
    };
    const messages = [
      { id: 'm1', channel: 'js', userId: 'ext-user', conversationId: 'ext-a', conversationName: '外部会话A', question: '外部问题A', answer: '外部回答A', sessionId: 's-ext', agentId: 'opencode', status: 'done', receivedAt: 2000, repliedAt: 2500 },
      { id: 'm2', channel: 'js', userId: 'js-local', conversationId: 'js-default', conversationName: '默认会话', question: '默认问题', answer: '默认回答', sessionId: 's-def', agentId: 'opencode', status: 'done', receivedAt: 1000, repliedAt: 1500 },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/channels/config')) return ok(cfg);
      if (u.startsWith('/api/channels/status')) return ok({ status: { started: true, channels: {} }, logs: [] });
      if (u.startsWith('/api/channels/messages')) return ok({ messages });
      if (u.startsWith('/api/agents')) return ok({ agents: [] });
      if (u.startsWith('/api/projects')) return ok({ projects: [] });
      return ok({});
    }));
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const tabs = w.findAll('.cv-group-tabs .el-tabs__item').map((x) => x.text());
    expect(tabs).toContain('外部会话A');
    expect(tabs).toContain('默认会话');
    expect(w.text()).toContain('外部问题A');
    expect(w.text()).toContain('外部回答A');
    expect(w.text()).not.toContain('旧本地消息');
    localStorage.removeItem('df.channels.simChat.js');
    w.unmount();
  });

  it('JS 聊天框发送调用 jsMessage，并按服务端记录刷新对话', async () => {
    const cfg: any = {
      accessMode: 'all', whitelist: [], bindings: [], conversations: [], workDir: '', defaultAgent: '',
      channels: [{ id: 'js', title: 'JS', hint: '', fields: [], configJson: false, enabled: true, pluginPath: '', config: {}, secretsSet: {}, meta: {} }],
      status: { started: true, channels: {} }, logs: [],
    };
    const messages: any[] = [];
    const jsPosts: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/channels/js/message') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        jsPosts.push(body);
        messages.push({
          id: 'm-new', channel: 'js', userId: body.userId, conversationId: body.conversationId, conversationName: body.conversationId,
          question: body.text, answer: '服务端回答', sessionId: 's-new', agentId: 'opencode', status: 'done', receivedAt: 3000, repliedAt: 3500,
        });
        return ok({ status: 'ok', reply: '服务端回答' });
      }
      if (u.startsWith('/api/channels/config')) return ok(cfg);
      if (u.startsWith('/api/channels/status')) return ok({ status: { started: true, channels: {} }, logs: [] });
      if (u.startsWith('/api/channels/messages')) return ok({ messages });
      if (u.startsWith('/api/agents')) return ok({ agents: [] });
      if (u.startsWith('/api/projects')) return ok({ projects: [] });
      return ok({});
    }));
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    await w.find('.cv-sim-textarea textarea').setValue('你好 JS');
    await flushPromises();
    const sendBtn = w.findAll('.cv-sim-toolbar button').find((b) => b.classes().includes('el-button--primary'));
    expect(sendBtn).toBeTruthy();
    await sendBtn!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(jsPosts.at(-1)).toMatchObject({ text: '你好 JS', userId: 'js-local', conversationId: 'js-default' });
    expect(w.text()).toContain('你好 JS');
    expect(w.text()).toContain('服务端回答');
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

  it('会话链接在 URL 中同时带上 sessionid 与对应工作流路径', async () => {
    const cfg: any = {
      accessMode: 'all', whitelist: [], bindings: [], conversations: [], workDir: '', defaultAgent: '',
      channels: [{ id: 'js', title: 'JS', hint: '', fields: [], configJson: false, enabled: true, pluginPath: '', config: {}, secretsSet: {}, meta: {} }],
      status: { started: true, channels: {} }, logs: [],
    };
    const wfPath = 'D:/work/.opencode/workflows_temp/20260101_120000_abc/100_提示词.md';
    const messages = [{
      id: 'm-wf', channel: 'js', userId: 'js-local', conversationId: 'js-default', conversationName: '默认会话',
      question: '触发工作流', answer: '完成', workflowPath: wfPath, sessionId: 's_wf', agentId: 'opencode',
      status: 'done', receivedAt: 1000, repliedAt: 2000,
    }];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.startsWith('/api/channels/config')) return ok(cfg);
      if (u.startsWith('/api/channels/status')) return ok({ status: { started: true, channels: {} }, logs: [] });
      if (u.startsWith('/api/channels/messages')) return ok({ messages });
      if (u.startsWith('/api/agents')) return ok({ agents: [] });
      if (u.startsWith('/api/projects')) return ok({ projects: [] });
      return ok({});
    }));
    const opened: any[] = [];
    const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);
    window.addEventListener('df-open-session', onOpen);
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const link = w.findAll('a.cv-session-link').find((a) => a.text().trim() === 's_wf');
    expect(link).toBeTruthy();
    const href = String(link!.attributes('href') || '');
    expect(href).toContain('sessionid=s_wf');
    expect(href).toContain(`workflowPath=${encodeURIComponent(wfPath)}`);
    await link!.trigger('click');
    expect(opened.some((d) => d.sessionId === 's_wf' && d.workflowPath === wfPath)).toBe(true);
    window.removeEventListener('df-open-session', onOpen);
    w.unmount();
  });

  it('JS 会话的本群 Agent/工作目录默认选中当前默认启动设置，可更换', async () => {
    const posts: any[] = [];
    const cfg: any = {
      accessMode: 'all', whitelist: [], bindings: [], conversations: [], workDir: '/work/default', defaultAgent: 'a1',
      channels: [{ id: 'js', title: 'JS', hint: '', fields: [], configJson: false, enabled: true, pluginPath: '', config: {}, secretsSet: {}, meta: {} }],
      status: { started: true, channels: {} }, logs: [],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/channels/config') && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body || '{}')));
        return ok(cfg);
      }
      if (u.startsWith('/api/channels/config')) return ok(cfg);
      if (u.startsWith('/api/channels/status')) return ok({ status: { started: true, channels: {} }, logs: [] });
      if (u.startsWith('/api/channels/messages')) return ok({ messages: [] });
      if (u.startsWith('/api/agents')) return ok({ default: 'a1', agents: [{ id: 'a1', name: 'Alpha' }, { id: 'a2', name: 'Beta' }] });
      if (u.startsWith('/api/projects')) return ok({ projects: [] });
      return ok({});
    }));
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const groupBlock = w.findAll('.cv-group-settings').find((el) => el.find('.cv-group-id').exists());
    expect(groupBlock).toBeTruthy();
    expect(groupBlock!.text()).toContain('Alpha');
    expect(groupBlock!.text()).toContain('default');

    const selects = groupBlock!.findAllComponents({ name: 'ElSelect' });
    selects[0].vm.$emit('update:modelValue', 'a2');
    selects[1].vm.$emit('update:modelValue', '/work/other');
    await flushPromises();
    const saveBtn = groupBlock!.find('.cv-group-save');
    await saveBtn.trigger('click');
    await flushPromises();
    expect(posts.length).toBe(1);
    const conv = posts[0].conversations.find((c: any) => c.channel === 'js' && c.conversationId === 'js-default');
    expect(conv).toMatchObject({ agentId: 'a2', workDir: '/work/other' });
    w.unmount();
  });

  it('JS 接口接入：显示任务列表、可添加任务（工作目录+功能），点击任务可跳转任务队列', async () => {
    clearSchedulerOpen();
    const taskPosts: any[] = [];
    const cfg: any = {
      accessMode: 'all', whitelist: [], bindings: [], conversations: [], workDir: '', defaultAgent: '',
      channels: [{ id: 'js', title: 'JS', hint: '', fields: [], configJson: false, enabled: true, pluginPath: '', config: {}, secretsSet: {}, meta: {} }],
      status: { started: true, channels: {} }, logs: [],
    };
    const tasks = [{ id: 't_js1', name: '实现功能A', type: 'ai', cwd: 'D:/proj', enabled: false, once: true, prompt: '实现功能A', source: 'js', createdAt: 1000, lastJobId: 'j_js1', lastJobStatus: 3, lastJobTime: 2000 }];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/channels/js/tasks')) return ok({ status: 'ok', tasks });
      if (u.startsWith('/api/channels/js/task') && init?.method === 'POST') {
        taskPosts.push(JSON.parse(String(init.body || '{}')));
        return ok({ status: 'ok', reply: '已添加任务', task: { id: 't_js2', name: '实现功能B' }, job: { jobId: 'j_js2' } });
      }
      if (u.startsWith('/api/channels/config')) return ok(cfg);
      if (u.startsWith('/api/channels/status')) return ok({ status: { started: true, channels: {} }, logs: [] });
      if (u.startsWith('/api/channels/messages')) return ok({ messages: [] });
      if (u.startsWith('/api/agents')) return ok({ agents: [] });
      if (u.startsWith('/api/projects')) return ok({ projects: [{ id: 'p1', name: 'P', root: 'D:/proj' }] });
      return ok({});
    }));
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    expect(w.find('.cv-js-tasks').exists()).toBe(true);
    expect(w.find('.cv-js-tasks').text()).toContain('实现功能A');
    const enterBtn = w.findAll('.cv-js-tasks .el-table button').find((b) => b.text().length > 0);
    expect(enterBtn).toBeTruthy();
    await enterBtn!.trigger('click');
    expect(pendingSchedulerOpen.value).toMatchObject({ taskId: 't_js1', jobId: 'j_js1' });
    clearSchedulerOpen();

    const ta = w.find('.cv-js-task-form textarea');
    await ta.setValue('实现功能B');
    const addBtn = w.findAll('.cv-js-task-form button').find((b) => b.classes().includes('el-button--primary'));
    expect(addBtn).toBeTruthy();
    await addBtn!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(taskPosts.at(-1)).toMatchObject({ prompt: '实现功能B' });
    w.unmount();
  });
});

describe('ChannelsView WeLink 登录', () => {
  it('查询到未登录时弹出登录框，展示二维码文本与手动登录命令', async () => {
    const cfg: any = {
      accessMode: 'all', whitelist: [], bindings: [], conversations: [], workDir: '', defaultAgent: '',
      channels: [{
        id: 'welink',
        title: 'WeLink',
        hint: '',
        fields: [{ key: 'groupId', label: 'Group ID', dataField: 'wl-group-id' }],
        configJson: false,
        enabled: true,
        pluginPath: '',
        config: { groupId: '11111111', cliPath: 'welink-cli' },
        secretsSet: {},
        meta: {},
      }],
      status: { started: false, channels: {} },
      logs: [],
    };
    const loginState = {
      auth: 'need_login',
      loginPending: true,
      loginQr: '██  ██\n  ████\n██  ██',
      loginText: '',
      loginUrl: '',
      loginCli: 'welink-cli',
    };
    const authCalls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/channels/auth')) {
        authCalls.push(JSON.parse(String(init?.body || '{}')));
        return ok({ ok: false, status: 'need_login', state: loginState });
      }
      if (u.startsWith('/api/channels/config')) return ok(cfg);
      if (u.startsWith('/api/channels/status')) return ok({ status: { started: false, channels: { welink: loginState } }, logs: [] });
      if (u.startsWith('/api/channels/messages')) return ok({ messages: [] });
      if (u.startsWith('/api/channels/projects')) return ok({ projects: [] });
      if (u.startsWith('/api/agents')) return ok({ agents: [] });
      if (u.startsWith('/api/projects')) return ok({ projects: [] });
      return ok({});
    }));
    const w = mountC(ChannelsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(authCalls.length).toBeGreaterThan(0);
    expect(authCalls[0]).toMatchObject({ channel: 'welink', launch: true });
    const dialog = document.body.querySelector('.cv-login-dialog');
    expect(dialog).toBeTruthy();
    const text = dialog?.textContent || '';
    expect(text).toContain('welink-cli auth login');
    expect(text).toContain('██');
    w.unmount();
    document.body.innerHTML = '';
  });
});
