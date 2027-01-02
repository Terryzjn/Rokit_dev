'use strict';

// ROKIT-AI-PROVIDER-REPAIR-PHASE2-001
// secrets 自定义 Header 安全存储：mock keytar，不读取真实 OS 凭据。
// 覆盖合并写入、覆盖写入、清除、失败回滚。

const Module = require('module');

let mockKeytar;
let failWrites = false;

function injectMockKeytar() {
  const store = Object.create(null);
  mockKeytar = {
    _store: store,
    setPassword: async function (service, account, value) {
      if (failWrites) throw new Error('mock keytar write failed');
      store[service + '|' + account] = value;
    },
    getPassword: async function (service, account) {
      return store[service + '|' + account] || null;
    },
    deletePassword: async function (service, account) {
      delete store[service + '|' + account];
    }
  };
  const origLoad = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === 'keytar') return mockKeytar;
    return origLoad.call(this, request, parent, ...rest);
  };
  return function restore() { Module._load = origLoad; };
}

let restoreKeytar;
let secrets;

beforeEach(() => {
  failWrites = false;
  restoreKeytar = injectMockKeytar();
  const id = require.resolve('../electron/secrets');
  delete require.cache[id];
  secrets = require('../electron/secrets');
});

afterEach(async () => {
  try { await secrets.clearCustomHeaders(); } catch (_) {}
  if (restoreKeytar) restoreKeytar();
  const id = require.resolve('../electron/secrets');
  delete require.cache[id];
});

describe('secrets · 自定义 Header 安全存储', () => {
  it('写入后可往返读取，未配置时返回空对象', async () => {
    expect(await secrets.getCustomHeaders()).toEqual({});
    const ok = await secrets.setCustomHeaders({ 'X-Trace-Id': 'trace-secret' });
    expect(ok).toBe(true);
    expect(await secrets.getCustomHeaders()).toEqual({ 'X-Trace-Id': 'trace-secret' });
    expect(mockKeytar._store['Rokit|llm-custom-headers']).toContain('trace-secret');
  });

  it('默认合并新旧 Header；merge:false 时覆盖', async () => {
    await secrets.setCustomHeaders({ 'X-A': 'v1' });
    await secrets.setCustomHeaders({ 'X-B': 'v2' });
    expect(await secrets.getCustomHeaders()).toEqual({ 'X-A': 'v1', 'X-B': 'v2' });

    await secrets.setCustomHeaders({ 'X-C': 'v3' }, { merge: false });
    expect(await secrets.getCustomHeaders()).toEqual({ 'X-C': 'v3' });
  });

  it('clearCustomHeaders 清空槽位', async () => {
    await secrets.setCustomHeaders({ 'X-A': 'v1' });
    await secrets.clearCustomHeaders();
    expect(await secrets.getCustomHeaders()).toEqual({});
  });

  it('写入失败时返回 false 且恢复旧缓存值，避免残留未持久化新值', async () => {
    await secrets.setCustomHeaders({ 'X-A': 'old-value' });
    failWrites = true;
    const ok = await secrets.setCustomHeaders({ 'X-B': 'new-value' });
    expect(ok).toBe(false);
    const got = await secrets.getCustomHeaders();
    expect(got).toEqual({ 'X-A': 'old-value' });
    expect(got['X-B']).toBeUndefined();
  });

  it('空值/非字符串值被忽略，空结果删除槽位', async () => {
    await secrets.setCustomHeaders({ 'X-A': 'v1' });
    const ok = await secrets.setCustomHeaders({ 'X-A': '' }, { merge: false });
    expect(ok).toBe(true);
    expect(await secrets.getCustomHeaders()).toEqual({});
  });
});
