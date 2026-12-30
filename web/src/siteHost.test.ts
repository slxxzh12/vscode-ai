import { describe, it, expect } from 'vitest';
import { siteHost } from './siteHost';

describe('siteHost', () => {
  it('listenHost 非通配时直接使用监听地址', () => {
    expect(siteHost('127.0.0.1', '192.168.1.9', 'localhost')).toBe('127.0.0.1');
    expect(siteHost('192.168.1.50', '192.168.1.9', 'localhost')).toBe('192.168.1.50');
  });

  it('通配监听 + 本地回环访问时回退到服务端局域网 IP', () => {
    expect(siteHost('0.0.0.0', '192.168.1.9', 'localhost')).toBe('192.168.1.9');
    expect(siteHost('0.0.0.0', '192.168.1.9', '127.0.0.1')).toBe('192.168.1.9');
    expect(siteHost('', '192.168.1.9', '::1')).toBe('192.168.1.9');
  });

  it('通配监听 + 非回环访问时保留浏览器访问的主机名', () => {
    expect(siteHost('0.0.0.0', '192.168.1.9', 'example.com')).toBe('example.com');
  });

  it('没有局域网 IP 时退回浏览器主机名', () => {
    expect(siteHost('0.0.0.0', '', 'localhost')).toBe('localhost');
  });
});
