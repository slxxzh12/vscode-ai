// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../../test-utils';
import Base64Tool from './Base64Tool.vue';
import CodeEditor from '../../components/CodeEditor.vue';
import { t } from '../../i18n';

describe('Base64Tool', () => {
  it('编码成功展示编码成功状态', async () => {
    const w = mountC(Base64Tool);
    await flushPromises();
    const editors = w.findAllComponents(CodeEditor);
    editors[0].vm.$emit('update:modelValue', '你好');
    await flushPromises();
    await w.find('.b64-encode-btn').trigger('click');
    await flushPromises();
    expect(w.findAllComponents(CodeEditor)[1].props('modelValue')).toBe('5L2g5aW9');
    expect(w.find('.b64-encode-status').classes()).toContain('ok');
    expect(w.find('.b64-encode-status').text()).toBe(t('b64.encode_ok'));
  });

  it('编码失败展示编码失败状态', async () => {
    const w = mountC(Base64Tool);
    await flushPromises();
    const editors = w.findAllComponents(CodeEditor);
    editors[0].vm.$emit('update:modelValue', '\uD800');
    await flushPromises();
    await w.find('.b64-encode-btn').trigger('click');
    await flushPromises();
    expect(w.find('.b64-encode-status').classes()).toContain('fail');
    expect(w.find('.b64-encode-status').text()).toBe(t('b64.encode_fail_with', { msg: t('tools.b64.invalid') }));
  });

  it('解码成功与失败分别展示对应状态', async () => {
    const w = mountC(Base64Tool);
    await flushPromises();
    let editors = w.findAllComponents(CodeEditor);
    editors[1].vm.$emit('update:modelValue', 'aGVsbG8=');
    await flushPromises();
    await w.find('.b64-decode-btn').trigger('click');
    await flushPromises();
    editors = w.findAllComponents(CodeEditor);
    expect(editors[0].props('modelValue')).toBe('hello');
    expect(w.find('.b64-decode-status').classes()).toContain('ok');
    expect(w.find('.b64-decode-status').text()).toBe(t('b64.decode_ok_with', { enc: 'UTF-8' }));

    editors[1].vm.$emit('update:modelValue', 'aABlAGwAbABvAA==');
    await flushPromises();
    await w.find('.b64-decode-btn').trigger('click');
    await flushPromises();
    expect(w.findAllComponents(CodeEditor)[0].props('modelValue')).toBe('hello');
    expect(w.find('.b64-decode-status').text()).toBe(t('b64.decode_ok_with', { enc: 'UTF-16LE' }));

    editors = w.findAllComponents(CodeEditor);
    editors[1].vm.$emit('update:modelValue', '!!!not-base64!!!');
    await flushPromises();
    await w.find('.b64-decode-btn').trigger('click');
    await flushPromises();
    expect(w.find('.b64-decode-status').classes()).toContain('fail');
    expect(w.find('.b64-decode-status').text()).toBe(t('b64.decode_fail_with', { msg: t('tools.b64.invalid') }));
    expect(w.findAllComponents(CodeEditor)[0].props('modelValue')).toBe('');
  });
});
