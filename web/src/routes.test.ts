import { describe, it, expect } from 'vitest';
import { parseHashSegs, hashRailOf, hashHistoryTabOf, hashToolOf, isSideTab, RAILS, SIDE_TABS } from './routes';

describe('routes hash helpers', () => {
  it('parseHashSegs 解析并解码分段', () => {
    expect(parseHashSegs('#explorer/messages')).toEqual(['explorer', 'messages']);
    expect(parseHashSegs('#/proxy/master')).toEqual(['proxy', 'master']);
    expect(parseHashSegs('')).toEqual([]);
    expect(parseHashSegs('#tools/%E6%B5%8B%E8%AF%95')).toEqual(['tools', '测试']);
  });

  it('hashRailOf 识别栏位与兼容别名', () => {
    expect(hashRailOf('#explorer/tree')).toBe('explorer');
    expect(hashRailOf('#stat/scheduler')).toBe('stat');
    expect(hashRailOf('#proxy/llm')).toBe('proxy');
    expect(hashRailOf('#scheduler')).toBe('stat');
    expect(hashRailOf('#jobs')).toBe('stat');
    expect(hashRailOf('#unknown')).toBeNull();
    expect(hashRailOf('')).toBeNull();
  });

  it('hashHistoryTabOf 只在 explorer/history 下认子页', () => {
    expect(hashHistoryTabOf('#explorer/messages')).toBe('messages');
    expect(hashHistoryTabOf('#history/files')).toBe('files');
    expect(hashHistoryTabOf('#explorer/tree')).toBe('tree');
    expect(hashHistoryTabOf('#proxy/messages')).toBeNull();
    expect(hashHistoryTabOf('#explorer/bogus')).toBeNull();
  });

  it('hashToolOf 只认目录里的工具 id', () => {
    expect(hashToolOf('#tools/postman', ['postman', 'base64'])).toBe('postman');
    expect(hashToolOf('#tools/nope', ['postman'])).toBeNull();
    expect(hashToolOf('#explorer/postman', ['postman'])).toBeNull();
  });

  it('isSideTab 校验子页名', () => {
    expect(isSideTab('files')).toBe(true);
    expect(isSideTab('nope')).toBe(false);
    expect(isSideTab(undefined)).toBe(false);
  });

  it('常量与 windowState 类型保持一致', () => {
    expect(RAILS).toEqual(['explorer', 'stat', 'proxy']);
    expect(SIDE_TABS).toEqual(['messages', 'files', 'tree']);
  });
});
