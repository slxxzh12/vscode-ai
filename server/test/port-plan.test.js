import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDefaultPorts, DEFAULT_MAIN_PORT, LLM_RELAY_DEFAULT_PORT, NGINX_DEFAULT_PORT, AI_SITE_DEFAULT_PORT } from '@devflow/shared';
import { createProxyStore, normalizeRule, deepseekFlashSample } from '../proxy/proxy-store.js';
import { createAiSiteConfigStore, normalizeConfig } from '../ai-site/config-store.js';

const tmpFile = (name = 'rules.json') => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-portplan-')), name);

test('resolveDefaultPorts：附加端口从主端口起连续 +1..+4，主端口变化时整体平移', () => {
  assert.equal(DEFAULT_MAIN_PORT, 22222);
  assert.deepEqual(resolveDefaultPorts(22222), { main: 22222, llmRelay: 22223, proxy: 22224, site: 22225, gateway: 22226 });
  assert.deepEqual(resolveDefaultPorts(33333), { main: 33333, llmRelay: 33334, proxy: 33335, site: 33336, gateway: 33337 });
  assert.deepEqual(resolveDefaultPorts('bad'), resolveDefaultPorts(22222));
  // 兼容常量保持默认主端口对应的值
  assert.equal(LLM_RELAY_DEFAULT_PORT, 22223);
  assert.equal(NGINX_DEFAULT_PORT, 22224);
  assert.equal(AI_SITE_DEFAULT_PORT, 22225);
});

test('proxy-store：默认端口/自动分配从主端口连续取下一个空闲口，并避让内建端口', () => {
  const plan = resolveDefaultPorts(33333);
  assert.equal(normalizeRule({ name: 'a', mode: 'port', target: { protocol: 'http', host: '127.0.0.1', port: 1 } }, { defaultPort: plan.proxy }).listenPort, 33335);
  const store = createProxyStore({ file: tmpFile(), portPlan: plan });
  const a = store.create({ name: 'a', mode: 'port', target: { protocol: 'http', host: '127.0.0.1', port: 1 }, enabled: true });
  assert.equal(a.listenPort, 33335);
  assert.equal(store.portInfo().nextRulePort, 33338);
  const b = store.create({ name: 'b', mode: 'port', target: { protocol: 'http', host: '127.0.0.1', port: 1 }, enabled: true });
  assert.equal(b.listenPort, 33338, '跳过主端口+3(站点)/+4(网关) 后继续连续');
  assert.equal(store.portInfo().nextRulePort, 33339);
  assert.throws(
    () => store.create({ name: 'c', mode: 'port', listenPort: plan.site, target: { protocol: 'http', host: '127.0.0.1', port: 1 }, enabled: true }),
    (e) => e.code === 'port-in-use',
  );
  assert.throws(
    () => store.create({ name: 'd', mode: 'port', listenPort: plan.gateway, target: { protocol: 'http', host: '127.0.0.1', port: 1 }, enabled: true }),
    (e) => e.code === 'port-in-use',
  );
});

test('proxy-store：DeepSeek 样例按主端口取默认端口，旧默认端口的样例迁移到新端口', () => {
  const plan = resolveDefaultPorts(33333);
  const store = createProxyStore({ file: tmpFile(), portPlan: plan, seed: [deepseekFlashSample(plan.proxy)] });
  assert.equal(store.list()[0].listenPort, 33335);
  assert.equal(store.portInfo().nextRulePort, 33338);

  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ items: [{
    id: 'old', name: 'deepseek-flash', mode: 'port', listenHost: '0.0.0.0', listenPort: 22224,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'https', host: 'api.deepseek.com', port: 443 },
    tlsInsecure: true, headers: [], rewrites: [], capture: false, enabled: true,
  }] }), 'utf8');
  const migrated = createProxyStore({ file, portPlan: plan });
  assert.equal(migrated.list()[0].listenPort, 33335);
});

test('ai-site config-store：默认端口随主端口；旧默认 22300 自动迁到新默认端口', () => {
  const plan = resolveDefaultPorts(33333);
  const s = createAiSiteConfigStore({ file: tmpFile('config.json'), defaultPort: plan.site });
  assert.equal(s.get().listenPort, 33336);
  assert.equal(normalizeConfig({}, {}, { defaultPort: plan.site }).listenPort, 33336);

  const legacyFile = tmpFile('legacy-config.json');
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.writeFileSync(legacyFile, JSON.stringify({ listenPort: 22300, pathPrefix: '/ai' }), 'utf8');
  const legacy = createAiSiteConfigStore({ file: legacyFile, defaultPort: plan.site });
  assert.equal(legacy.get().listenPort, 33336);
});
