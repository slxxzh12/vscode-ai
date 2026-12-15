// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import Base64Panel from './Base64Panel.vue';
import CodeEditor from './CodeEditor.vue';
import { t } from '../i18n';

describe('Base64Panel', () => {
  it('挂载即显示 getText 的编码结果与编码成功状态，refresh 跟随更新', async () => {
    let src = 'hello';
    const w = mountC(Base64Panel, { props: { getText: () => src } });
    await flushPromises();
    expect(w.findAll('.b64pre')[0].text()).toBe('aGVsbG8=');
    expect(w.find('.b64encode-status').classes()).toContain('ok');
    expect(w.find('.b64encode-status').text()).toBe(t('b64.encode_ok'));
    src = 'hi';
    (w.vm as any).refresh();
    await flushPromises();
    expect(w.findAll('.b64pre')[0].text()).toBe('aGk=');
    expect(w.find('.b64encode-status').classes()).toContain('ok');
  });

  it('编码失败展示编码失败状态', async () => {
    const w = mountC(Base64Panel, { props: { getText: () => '\uD800' } });
    await flushPromises();
    expect(w.find('.b64encode-status').classes()).toContain('fail');
    expect(w.find('.b64encode-status').text()).toBe(t('b64.encode_fail'));
  });

  it('解码框输入合法 base64 出结果并展示解码成功，非法展示解码失败', async () => {
    const w = mountC(Base64Panel, { props: { getText: () => 'x' } });
    await flushPromises();
    const ed = w.findComponent(CodeEditor);
    ed.vm.$emit('update:modelValue', 'aGVsbG8=');
    await flushPromises();
    expect(w.findAll('.b64pre')[1].text()).toBe('hello');
    expect(w.find('.b64decode-status').classes()).toContain('ok');
    expect(w.find('.b64decode-status').text()).toBe(t('b64.decode_ok_with', { enc: 'UTF-8' }));

    ed.vm.$emit('update:modelValue', 'aABlAGwAbABvAA==');
    await flushPromises();
    expect(w.findAll('.b64pre')[1].text()).toBe('hello');
    expect(w.find('.b64decode-status').classes()).toContain('ok');
    expect(w.find('.b64decode-status').text()).toBe(t('b64.decode_ok_with', { enc: 'UTF-16LE' }));

    ed.vm.$emit('update:modelValue', '!!!not-base64!!!');
    await flushPromises();
    expect(w.find('.b64decode-status').classes()).toContain('fail');
    expect(w.find('.b64decode-status').text()).toBe(t('b64.decode_fail_with', { msg: t('fp.b64_invalid') }));
    expect(w.findAll('.b64pre')[1].text()).toBe('');
  });

  it('编码结果→解码 按钮把编码写入解码框并展示解码成功', async () => {
    const w = mountC(Base64Panel, { props: { getText: () => 'hello' } });
    await flushPromises();
    await w.findAll('.b64b')[1].trigger('click');
    await flushPromises();
    expect(w.findAll('.b64pre')[1].text()).toBe('hello');
    expect(w.find('.b64decode-status').classes()).toContain('ok');
    expect(w.find('.b64decode-status').text()).toBe(t('b64.decode_ok_with', { enc: 'UTF-8' }));
  });
});
