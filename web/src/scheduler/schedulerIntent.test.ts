// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { decodePromptBase64, parseSchedulerPromptFromSearch, parseSchedulerEditFromSearch, parseSchedulerOpenFromSearch, schedulerOpenUrl, requestSchedulerOpen, pendingSchedulerOpen, clearSchedulerOpen } from './schedulerIntent';

function b64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

describe('schedulerIntent', () => {
  it('解码 UTF-8 base64 提示词', () => {
    expect(decodePromptBase64(b64('分析一下日志'))).toBe('分析一下日志');
  });

  it('解码 URL-safe base64', () => {
    const raw = b64('a+b/c?').replace(/\+/g, '-').replace(/\//g, '_');
    expect(decodePromptBase64(raw)).toBe('a+b/c?');
  });

  it('兼容未转义时 + 被解码成空格', () => {
    expect(decodePromptBase64('Pj4 ')).toBe('>>>');
  });

  it('不带 run/hideInput 参数时只预填', () => {
    expect(parseSchedulerPromptFromSearch(`?aiPrompt=${encodeURIComponent(b64('hello'))}`))
      .toEqual({ prompt: 'hello', run: false, hideInput: false });
  });

  it('run=1 立即执行，hideInput=1 隐藏左侧输入区', () => {
    expect(parseSchedulerPromptFromSearch(`?prompt=${encodeURIComponent(b64('hello'))}&run=1&hideInput=1`))
      .toEqual({ prompt: 'hello', run: true, hideInput: true });
  });

  it('缺少提示词或解码失败返回 null', () => {
    expect(parseSchedulerPromptFromSearch('?run=1')).toBeNull();
    expect(parseSchedulerPromptFromSearch('?prompt=%%%')).toBeNull();
    expect(parseSchedulerPromptFromSearch(`?prompt=${encodeURIComponent(b64('   '))}`)).toBeNull();
  });

  it('解析编辑意图：原文 > 提示词 ID > Hash，只取一个', () => {
    const edit = parseSchedulerEditFromSearch(`?editTask=t1&promptId=3&promptHash=h3&prompt=${encodeURIComponent(b64('原文'))}`);
    expect(edit).toEqual({ taskId: 't1', promptId: '', promptHash: '', prompt: '原文' });

    const byId = parseSchedulerEditFromSearch('?editTask=t1&promptId=3&promptHash=h3');
    expect(byId).toEqual({ taskId: 't1', promptId: '3', promptHash: '', prompt: '' });

    const byHash = parseSchedulerEditFromSearch('?editTask=t1&promptHash=h3');
    expect(byHash).toEqual({ taskId: 't1', promptId: '', promptHash: 'h3', prompt: '' });

    expect(parseSchedulerEditFromSearch('?prompt=abc')).toBeNull();
  });

  it('解析任务队列定位参数：taskId/jobId/selectOnly', () => {
    expect(parseSchedulerOpenFromSearch('?schedTaskId=t1&schedJobId=j1&schedSelectOnly=1'))
      .toEqual({ taskId: 't1', jobId: 'j1', selectOnly: true });
    expect(parseSchedulerOpenFromSearch('?schedJobId=j2&schedSelectOnly=true'))
      .toEqual({ taskId: '', jobId: 'j2', selectOnly: true });
    expect(parseSchedulerOpenFromSearch('?schedTaskId=t3')).toEqual({ taskId: 't3', jobId: '', selectOnly: false });
    expect(parseSchedulerOpenFromSearch('?schedType=codegen')).toEqual({ taskId: '', jobId: '', selectOnly: false, type: 'codegen' });
    expect(parseSchedulerOpenFromSearch('?foo=bar')).toBeNull();
  });

  it('生成任务队列类型深链：写入 schedType', () => {
    expect(schedulerOpenUrl(
      { type: 'codegen' },
      'http://localhost:5173/?sessionid=s1#stat/scheduler',
    )).toBe('/?sessionid=s1&schedType=codegen#stat/scheduler');
  });

  it('生成任务队列深链：写入参数并保留原有 query 与 hash', () => {
    expect(schedulerOpenUrl(
      { taskId: 't1', jobId: 'j1', selectOnly: true },
      'http://localhost:5173/?sessionid=s1#stat/scheduler',
    )).toBe('/?sessionid=s1&schedTaskId=t1&schedJobId=j1&schedSelectOnly=1#stat/scheduler');
  });

  it('在嵌入 iframe 中请求打开任务队列时向父窗口转发消息', () => {
    const orig = Object.getOwnPropertyDescriptor(window, 'parent');
    const postMessage = vi.fn();
    try {
      Object.defineProperty(window, 'parent', { value: { postMessage, location: { origin: window.location.origin } }, configurable: true });
      requestSchedulerOpen({ taskId: 't1', jobId: 'j1', selectOnly: true });
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'df-scheduler-open', intent: { taskId: 't1', jobId: 'j1', selectOnly: true } },
        window.location.origin,
      );
      expect(pendingSchedulerOpen.value).toMatchObject({ taskId: 't1', jobId: 'j1', selectOnly: true });
    } finally {
      if (orig) Object.defineProperty(window, 'parent', orig);
      clearSchedulerOpen();
    }
  });
});
