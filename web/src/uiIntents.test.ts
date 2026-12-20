import { describe, it, expect, beforeEach } from 'vitest';
import {
  pendingTool, pendingToolTab, pendingProxyTab, pendingStartAgent, pendingStartAgentName,
  requestTool, clearPendingTool,
  requestToolTab, clearPendingToolTab,
  requestProxyTab, clearPendingProxyTab,
  requestStartAgent, clearPendingStartAgent,
  requestStartAgentNamed, clearPendingStartAgentName,
} from './uiIntents';

beforeEach(() => { clearPendingTool(); clearPendingToolTab(); clearPendingProxyTab(); clearPendingStartAgent(); clearPendingStartAgentName(); });

describe('uiIntents', () => {
  it('requestTool 置位并可清除', () => {
    expect(pendingTool.value).toBeNull();
    requestTool('yaml');
    expect(pendingTool.value).toBe('yaml');
    clearPendingTool();
    expect(pendingTool.value).toBeNull();
  });

  it('requestToolTab 置位并可清除', () => {
    expect(pendingToolTab.value).toBeNull();
    requestToolTab('notepad');
    expect(pendingToolTab.value).toBe('notepad');
    clearPendingToolTab();
    expect(pendingToolTab.value).toBeNull();
  });

  it('requestProxyTab 置位并可清除', () => {
    expect(pendingProxyTab.value).toBeNull();
    requestProxyTab('nginx');
    expect(pendingProxyTab.value).toBe('nginx');
    clearPendingProxyTab();
    expect(pendingProxyTab.value).toBeNull();
  });

  it('requestStartAgent 置位并可清除', () => {
    expect(pendingStartAgent.value).toBe(false);
    requestStartAgent();
    expect(pendingStartAgent.value).toBe(true);
    clearPendingStartAgent();
    expect(pendingStartAgent.value).toBe(false);
  });

  it('requestStartAgentNamed 带名称置位并可清除', () => {
    expect(pendingStartAgentName.value).toBeNull();
    requestStartAgentNamed('temp_agent');
    expect(pendingStartAgentName.value).toBe('temp_agent');
    clearPendingStartAgentName();
    expect(pendingStartAgentName.value).toBeNull();
  });
});
