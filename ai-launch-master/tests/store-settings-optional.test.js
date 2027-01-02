'use strict';

// ROKIT-AI-PROVIDER-REPAIR-PHASE2-001
// 设置可选字段持久化（JSON 兜底模式，离线隔离临时目录）：
// 默认值、保存/重启读取、旧配置无迁移兼容、非法值规范化。

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

function installSqliteBlock() {
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'better-sqlite3' || request === 'node:sqlite') {
      const e = new Error("Cannot find module '" + request + "'");
      e.code = 'MODULE_NOT_FOUND';
      throw e;
    }
    return orig.call(this, request, parent, isMain);
  };
  return function restore() { Module._load = orig; };
}

function loadStoreAsJson() {
  const id = require.resolve('../electron/store');
  delete require.cache[id];
  return require('../electron/store');
}

let tmpDir;
let dbPath;
let jsonFile;
let restoreSqlite;
let Store;

beforeEach(() => {
  restoreSqlite = installSqliteBlock();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-store-opt-'));
  dbPath = path.join(tmpDir, 'test.db');
  jsonFile = path.join(tmpDir, 'ai-launch-master-data.json');
  ({ Store } = loadStoreAsJson());
});

afterEach(() => {
  restoreSqlite();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  const id = require.resolve('../electron/store');
  delete require.cache[id];
});

describe('Store 可选设置字段 · 默认值与旧配置兼容', () => {
  it('默认设置包含可选字段默认值，DeepSeek 默认 Base URL / 模型已统一', () => {
    const store = new Store(dbPath);
    expect(store.mode).toBe('json');
    const s = store.getSettings();
    expect(s.provider).toBe('');
    expect(s.base_url).toBe('https://api.deepseek.com');
    expect(s.model).toBe('deepseek-flash');
    expect(s.api_path).toBe('');
    expect(s.auth_type).toBe('bearer');
    expect(s.auth_header_name).toBe('');
    expect(s.auth_query_param).toBe('');
    expect(s.custom_header_names).toBe('');
    expect(s.max_tokens_field).toBe('');
    expect(s.omit_temperature).toBe('');
  });

  it('旧配置 JSON 无任何可选字段时无需迁移即可读取并保存', () => {
    const s1 = new Store(dbPath);
    s1.saveSettings({ provider: 'deepseek', base_url: 'https://api.deepseek.com', model: 'deepseek-flash' });
    const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(raw.settings).toBeDefined();
    delete raw.settings.api_path;
    delete raw.settings.auth_type;
    delete raw.settings.auth_header_name;
    delete raw.settings.auth_query_param;
    delete raw.settings.custom_header_names;
    delete raw.settings.max_tokens_field;
    delete raw.settings.omit_temperature;
    fs.writeFileSync(jsonFile, JSON.stringify(raw, null, 2));

    const s2 = new Store(dbPath);
    const got = s2.getSettings();
    expect(got.provider).toBe('deepseek');
    expect(got.base_url).toBe('https://api.deepseek.com');
    expect(got.model).toBe('deepseek-flash');
    expect(got.auth_type).toBe('bearer');
    expect(got.api_path).toBe('');
    expect(got.custom_header_names).toBe('');
  });

  it('保存可选字段后重启（重新实例化）仍能读取', () => {
    const s1 = new Store(dbPath);
    s1.saveSettings({
      provider: 'custom',
      base_url: 'https://proxy.example/v1',
      model: 'custom-model',
      api_path: '/v2/chat/completions',
      auth_type: 'query',
      auth_query_param: 'api_key',
      custom_header_names: JSON.stringify(['X-Trace-Id']),
      max_tokens_field: 'max_completion_tokens',
      omit_temperature: '1'
    });
    const s2 = new Store(dbPath);
    const got = s2.getSettings();
    expect(got.api_path).toBe('/v2/chat/completions');
    expect(got.auth_type).toBe('query');
    expect(got.auth_query_param).toBe('api_key');
    expect(got.custom_header_names).toBe(JSON.stringify(['X-Trace-Id']));
    expect(got.max_tokens_field).toBe('max_completion_tokens');
    expect(got.omit_temperature).toBe('1');
    expect(got.api_key).toBe('');
  });

  it('非法可选值被规范化为安全默认值', () => {
    const s = new Store(dbPath);
    const r = s.saveSettings({
      provider: 'custom',
      base_url: 'https://proxy.example/v1',
      model: 'm',
      auth_type: 'unsupported-auth',
      max_tokens_field: 'bad_field',
      omit_temperature: 'maybe',
      custom_header_names: 'x'.repeat(5000)
    });
    expect(r.auth_type).toBe('bearer');
    expect(r.max_tokens_field).toBe('');
    expect(r.omit_temperature).toBe('');
    expect(r.custom_header_names).toBe('');
  });

  it('settings 数据不保存任何额外 Header 值字段', () => {
    const s = new Store(dbPath);
    s.saveSettings({
      provider: 'custom', base_url: 'https://proxy.example/v1', model: 'm',
      custom_header_names: JSON.stringify(['X-Trace-Id'])
    });
    const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    const text = JSON.stringify(raw);
    expect(Object.keys(raw.settings)).not.toContain('custom_headers');
    expect(text).toContain('X-Trace-Id');
    expect(text).not.toContain('trace-secret');
  });
});
