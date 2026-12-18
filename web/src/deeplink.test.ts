import { describe, it, expect } from 'vitest';
import { parseAgentParam, parseOpenParam, parseSessionParam, parseVoidAgent, parseVoidProject } from './deeplink';

describe('parseOpenParam', () => {
  it('解析并解码 open 参数', () => {
    expect(parseOpenParam('?open=C%3A%5Ctmp%5Ca.md')).toBe('C:\\tmp\\a.md');
  });
  it('无 open 返回 null', () => {
    expect(parseOpenParam('')).toBeNull();
    expect(parseOpenParam('?x=1')).toBeNull();
  });
  it('允许省略问号', () => {
    expect(parseOpenParam('open=%2Fhome%2Fb.yaml')).toBe('/home/b.yaml');
  });
});

describe('parseVoidProject', () => {
  it('解析并解码 voidProject 参数', () => {
    expect(parseVoidProject('?voidProject=demo')).toBe('demo');
    expect(parseVoidProject('?voidProject=a%20b')).toBe('a b');
  });
  it('无 voidProject 返回 null', () => {
    expect(parseVoidProject('')).toBeNull();
    expect(parseVoidProject('?open=x')).toBeNull();
  });
});

describe('parseVoidAgent', () => {
  it('解析 voidAgent 标记', () => {
    expect(parseVoidAgent('?voidProject=demo&voidAgent=1')).toBe(true);
    expect(parseVoidAgent('voidAgent=1')).toBe(true);
  });
  it('未标记返回 false', () => {
    expect(parseVoidAgent('')).toBe(false);
    expect(parseVoidAgent('?voidProject=demo')).toBe(false);
    expect(parseVoidAgent('?voidAgent=0')).toBe(false);
  });
});

describe('parseSessionParam', () => {
  it('解析 sessionid 参数并兼容 sessionId', () => {
    expect(parseSessionParam('?sessionid=s_123')).toBe('s_123');
    expect(parseSessionParam('?sessionId=s_456')).toBe('s_456');
    expect(parseSessionParam('?sessionid=a%20b')).toBe('a b');
  });
  it('无会话参数返回 null', () => {
    expect(parseSessionParam('')).toBeNull();
    expect(parseSessionParam('?open=x')).toBeNull();
    expect(parseSessionParam('?sessionid=')).toBeNull();
  });
});

describe('parseAgentParam', () => {
  it('解析 agent 参数并兼容 agentId', () => {
    expect(parseAgentParam('?sessionid=ses_1&agent=nga')).toBe('nga');
    expect(parseAgentParam('?agentId=opencode')).toBe('opencode');
    expect(parseAgentParam('?agent=%20nga%20')).toBe('nga');
  });
  it('无 agent 参数返回 null', () => {
    expect(parseAgentParam('')).toBeNull();
    expect(parseAgentParam('?sessionid=ses_1')).toBeNull();
    expect(parseAgentParam('?agent=')).toBeNull();
  });
});
