// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { mountC } from '../test-utils';
import { locale } from '../i18n';
import OpencodeInstallDialog from './OpencodeInstallDialog.vue';

const status = (state: string) => ({
  supported: true,
  platform: 'win32',
  arch: 'x64',
  anyInstalled: false,
  installed: [],
  target: 'C:\\app\\soft\\opencode.exe',
  downloadUrl: 'https://example.test/opencode.zip',
  download: {
    state,
    downloaded: 0,
    total: 0,
    percent: 0,
    error: state === 'error' ? 'boom' : '',
    path: '',
    userPath: false,
    startedAt: 0,
    finishedAt: 0,
  },
}) as any;

afterEach(() => { locale.value = 'zh-CN'; });

describe('OpencodeInstallDialog', () => {
  it('缺 key 时展示 DeepSeek 购买引导并可跳转 LLM 中转设置', async () => {
    const w = mountC(OpencodeInstallDialog, { props: { open: true, status: status('downloading'), installing: false, needApiKey: true } });
    const hint = w.find('[data-test="api-key-hint"]');
    expect(hint.exists()).toBe(true);
    expect(hint.find('a').attributes('href')).toBe('https://platform.deepseek.com/top_up');
    await w.find('[data-test="open-llm"]').trigger('click');
    expect(w.emitted('open-llm')).toBeTruthy();
  });

  it('已配置 key 时不展示购买引导', () => {
    const w = mountC(OpencodeInstallDialog, { props: { open: true, status: status('downloading'), installing: false, needApiKey: false } });
    expect(w.find('[data-test="api-key-hint"]').exists()).toBe(false);
    expect(w.find('[data-test="open-llm"]').exists()).toBe(false);
  });

  it('下载失败时显示重试按钮', async () => {
    const w = mountC(OpencodeInstallDialog, { props: { open: true, status: status('error'), installing: false, needApiKey: false } });
    const retry = w.find('[data-test="install"]');
    expect(retry.exists()).toBe(true);
    expect(retry.text()).toContain('重试');
    await retry.trigger('click');
    expect(w.emitted('install')).toBeTruthy();
  });
});
