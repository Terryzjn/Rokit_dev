// P2-3 Renderer 状态安全边界与并发保护专项测试（ROKIT-UNIVERSAL-ONLINE-VOICE-P2-3-IMPLEMENTATION-001）
//
// 覆盖：
// - M18：真实异步时序与并发竞争（aiCredRefresh / 治理区刷新 / 检测批次 / 生成预检 / 保存提交）
// - M20：Renderer 无凭据明文（输入框提交前清空、失败/异常不回填、state/JSON/toast 无明文、不落 Web Storage）
// - M21：日志与错误信息脱敏（_rokitRedactSecretText 及 _aiCredSetMessage / _veOpErrorText / _veVoiceGovToast / 保存异常）
// 全部离线 Mock/Fixture/VM 沙箱，不调用真实 API/Key/OS 凭据，不修改生产能力目录。

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scriptBlocks = idxHtml.match(/<script>([\s\S]*?)<\/script>/g) || [];
let scriptSrc = '';
for (const b of scriptBlocks) {
  const inner = b.replace(/<\/?script>/g, '');
  if (inner.length > scriptSrc.length) scriptSrc = inner;
}

function findBalance(src, start) {
  let d = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
    } else if (c === '{') d++;
    else if (c === '}') { d--; if (d === 0) return i; }
  }
  return -1;
}
function extractFn(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*((?:async[ \\t]+)?function[ \\t]+' + name + '[ \\t]*\\()', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find function ' + name);
  const startIdx = m.index + m[0].indexOf(m[1]);
  const bs = scriptSrc.indexOf('{', startIdx);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error(name + ' unbalanced');
  return scriptSrc.slice(startIdx, be + 1);
}
function extractWindowFn(name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(window\\.' + name + '[ \\t]*=)', 'm');
  const m = scriptSrc.match(re);
  if (!m) throw new Error('cannot find window.' + name);
  const startIdx = m.index + m[0].indexOf('window.' + name);
  const bs = scriptSrc.indexOf('{', startIdx);
  const be = findBalance(scriptSrc, bs);
  if (be < 0) throw new Error('window.' + name + ' unbalanced');
  return scriptSrc.slice(startIdx, be + 1) + ';';
}

function flush(rounds) {
  const n = rounds || 3;
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) {
    p = p.then(function () { return new Promise(function (r) { setTimeout(r, 0); }); });
  }
  return p;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
  return { promise: promise, resolve: resolve, reject: reject };
}
function clone(v) { return JSON.parse(JSON.stringify(v)); }

// ================= M18 aiCredRefresh 乱序保护 =================

function makeAiCredSandbox() {
  const capsCalls = [];
  const credsCalls = [];
  const statusCalls = [];
  const fills = [];
  const renders = [];
  const toasts = [];
  const dom = {
    aiCredMessage: { textContent: '' }
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: {},
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    toast: function (msg) { toasts.push(String(msg)); },
    _aiCredState: { capabilities: [], credentials: [], statusByCap: {}, pendingOperations: [] },
    _aiCredRefreshSeq: 0,
    _aiCredFillSelects: function () {
      fills.push({
        caps: sb._aiCredState.capabilities.map(function (c) { return c.capabilityId; }),
        creds: sb._aiCredState.credentials.map(function (c) { return c.credentialId; })
      });
    },
    _aiCredRender: function () {
      renders.push({
        caps: sb._aiCredState.capabilities.map(function (c) { return c.capabilityId; }),
        status: clone(sb._aiCredState.statusByCap)
      });
    }
  };
  sb.api = {
    aiCapabilityList: function () { const d = deferred(); capsCalls.push(d); return d.promise; },
    aiCredentialList: function () { const d = deferred(); credsCalls.push(d); return d.promise; },
    aiCredentialStatus: function (payload) {
      const d = deferred();
      statusCalls.push({ payload: payload, d: d });
      return d.promise;
    }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  code += '\n' + extractFn('_rokitRedactSecretText');
  code += '\n' + extractFn('_aiCredReason');
  code += '\n' + extractFn('_aiCredSetMessage');
  code += '\n' + extractWindowFn('aiCredRefresh');
  vm.runInContext(code, sb);
  return { sb: sb, dom: dom, capsCalls: capsCalls, credsCalls: credsCalls, statusCalls: statusCalls, fills: fills, renders: renders, toasts: toasts };
}

describe('M18 Renderer 状态并发保护 · aiCredRefresh', function () {
  test('旧刷新（caps/creds/逐能力状态/渲染/错误）不得覆盖最新刷新状态', async function () {
    const h = makeAiCredSandbox();
    const pOld = h.sb.window.aiCredRefresh();
    const pNew = h.sb.window.aiCredRefresh();
    expect(h.capsCalls.length).toBe(2);

    // 最新刷新先返回：只保留 pilot 能力，旧刷新不得覆盖
    h.capsCalls[1].resolve({ ok: true, capabilities: [{ capabilityId: 'cap_new', pilot: true }, { capabilityId: 'cap_hidden', pilot: false }] });
    h.credsCalls[1].resolve({ ok: true, credentials: [{ credentialId: 'cred_new' }], pendingOperations: [{ operationId: 'op_new' }] });
    await flush(3);
    expect(h.fills.length).toBe(1);
    expect(h.statusCalls.length).toBe(1);
    expect(h.statusCalls[0].payload.capabilityId).toBe('cap_new');

    h.statusCalls[0].d.resolve({ ok: true, ready: true, credentialRef: { credentialId: 'cred_new' } });
    await pNew;
    await flush(2);
    expect(h.renders.length).toBe(1);
    expect(h.sb._aiCredState.capabilities.map(function (c) { return c.capabilityId; })).toEqual(['cap_new']);
    expect(h.sb._aiCredState.credentials.map(function (c) { return c.credentialId; })).toEqual(['cred_new']);
    expect(h.sb._aiCredState.pendingOperations.map(function (o) { return o.operationId; })).toEqual(['op_new']);
    expect(h.sb._aiCredState.statusByCap.cap_new).toMatchObject({ ready: true });

    const fillsBefore = h.fills.length;
    const rendersBefore = h.renders.length;
    const statusBefore = h.statusCalls.length;

    // 旧刷新列表响应晚到：完全不写入/不渲染/不发状态请求
    h.capsCalls[0].resolve({ ok: true, capabilities: [{ capabilityId: 'cap_old', pilot: true }] });
    h.credsCalls[0].resolve({ ok: true, credentials: [{ credentialId: 'cred_old' }], pendingOperations: [] });
    await pOld;
    await flush(3);
    expect(h.sb._aiCredState.capabilities.map(function (c) { return c.capabilityId; })).toEqual(['cap_new']);
    expect(h.sb._aiCredState.credentials.map(function (c) { return c.credentialId; })).toEqual(['cred_new']);
    expect(h.sb._aiCredState.statusByCap.cap_old).toBeUndefined();
    expect(h.fills.length).toBe(fillsBefore);
    expect(h.renders.length).toBe(rendersBefore);
    expect(h.statusCalls.length).toBe(statusBefore);
  });

  test('旧刷新的逐能力状态晚到不得覆盖新状态，也不触发旧渲染', async function () {
    const h = makeAiCredSandbox();
    const pOld = h.sb.window.aiCredRefresh();
    h.capsCalls[0].resolve({ ok: true, capabilities: [{ capabilityId: 'cap_old', pilot: true }] });
    h.credsCalls[0].resolve({ ok: true, credentials: [{ credentialId: 'cred_old' }], pendingOperations: [] });
    await flush(3);
    expect(h.statusCalls.length).toBe(1);
    const oldStatus = h.statusCalls[0];

    const pNew = h.sb.window.aiCredRefresh();
    h.capsCalls[1].resolve({ ok: true, capabilities: [{ capabilityId: 'cap_new', pilot: true }] });
    h.credsCalls[1].resolve({ ok: true, credentials: [{ credentialId: 'cred_new' }], pendingOperations: [] });
    await flush(3);
    expect(h.statusCalls.length).toBe(2);
    const newStatus = h.statusCalls[1];
    newStatus.d.resolve({ ok: true, ready: true, credentialRef: { credentialId: 'cred_new' } });
    await pNew;
    await flush(2);
    expect(h.sb._aiCredState.statusByCap.cap_new).toMatchObject({ ready: true });
    const rendersBefore = h.renders.length;

    oldStatus.d.resolve({ ok: true, ready: false, reason: 'no-api-key' });
    await pOld;
    await flush(2);
    expect(h.sb._aiCredState.statusByCap.cap_new).toMatchObject({ ready: true });
    expect(h.sb._aiCredState.statusByCap.cap_old).toBeUndefined();
    expect(h.renders.length).toBe(rendersBefore);
  });

  test('旧刷新失败/错误提示不得覆盖最新状态；最新失败提示脱敏', async function () {
    const h = makeAiCredSandbox();
    const pOld = h.sb.window.aiCredRefresh();
    const pNew = h.sb.window.aiCredRefresh();
    h.capsCalls[1].resolve({ ok: true, capabilities: [{ capabilityId: 'cap_new', pilot: true }] });
    h.credsCalls[1].resolve({ ok: true, credentials: [{ credentialId: 'cred_new' }], pendingOperations: [] });
    await flush(3);
    h.statusCalls[0].d.resolve({ ok: true, ready: true });
    await pNew;
    await flush(2);
    expect(h.sb._aiCredState.statusByCap.cap_new).toMatchObject({ ready: true });

    // 旧刷新列表失败晚到：不覆盖状态、不写错误提示
    h.capsCalls[0].reject(new Error('stale boom sk-STALE1234567890'));
    h.credsCalls[0].resolve({ ok: true, credentials: [], pendingOperations: [] });
    await pOld;
    await flush(2);
    expect(h.sb._aiCredState.capabilities.map(function (c) { return c.capabilityId; })).toEqual(['cap_new']);
    expect(h.dom.aiCredMessage.textContent).toBe('');
    expect(h.toasts.join('|')).not.toContain('sk-STALE');

    // 最新刷新失败：错误提示经 _aiCredSetMessage 脱敏
    const pLatest = h.sb.window.aiCredRefresh();
    h.capsCalls[2].reject(new Error('latest boom sk-LATEST1234567890'));
    h.credsCalls[2].resolve({ ok: true, credentials: [], pendingOperations: [] });
    await pLatest;
    await flush(2);
    expect(h.dom.aiCredMessage.textContent).toContain('[REDACTED]');
    expect(h.dom.aiCredMessage.textContent).not.toContain('sk-LATEST');
    expect(h.toasts.join('|')).not.toContain('sk-LATEST');
    expect(h.sb._aiCredState.capabilities.map(function (c) { return c.capabilityId; })).toEqual(['cap_new']);
  });
});

// ================= M18 治理区状态刷新乱序保护 =================

function makeGovSandbox(opts) {
  opts = opts || {};
  const el = { textContent: 'initial' };
  const statusCalls = [];
  const statusDeferreds = [];
  const ensureDeferreds = [];
  const renderStatusCalls = [];
  const renderPendingCalls = [];
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: { voiceEngine: { onlineDetect: {} } },
    document: {
      getElementById: function (id) { return id === 'veGovStatus_deepseek' ? el : null; }
    },
    _veVoiceGovStatus: {},
    _veVoiceGovRefreshSeq: {},
    _veOpEngine: function () { return { id: 'deepseek', pilotCapabilityId: 'tts:deepseek' }; },
    _veVoiceGovCapId: function (eng) { return (eng && eng.pilotCapabilityId) ? String(eng.pilotCapabilityId) : ''; },
    _veVoiceGovScopeBuilt: function () { return {}; },
    _veVoiceGovernanceRenderPending: function (pid) { renderPendingCalls.push(pid); },
    _veVoiceGovernanceRenderStatus: function (pid, eng, st) { renderStatusCalls.push({ pid: pid, st: st }); }
  };
  if (opts.deferEnsure) {
    sb._veVoiceGovEnsureCaps = function () {
      const d = deferred();
      ensureDeferreds.push(d);
      return d.promise;
    };
  } else {
    sb._veVoiceGovEnsureCaps = function () { return Promise.resolve(); };
  }
  sb.api = {
    aiCredentialStatus: function (payload) {
      const d = deferred();
      statusCalls.push({ payload: payload, d: d });
      statusDeferreds.push(d);
      return d.promise;
    }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  vm.runInContext(extractFn('_veVoiceGovernanceRefresh'), sb);
  return {
    sb: sb, el: el, statusCalls: statusCalls, statusDeferreds: statusDeferreds,
    ensureDeferreds: ensureDeferreds, renderStatusCalls: renderStatusCalls,
    renderPendingCalls: renderPendingCalls
  };
}

describe('M18 Renderer 状态并发保护 · 治理区刷新', function () {
  test('旧治理状态响应晚到不得覆盖新状态/渲染', async function () {
    const h = makeGovSandbox({ deferEnsure: true });
    const pOld = h.sb._veVoiceGovernanceRefresh('deepseek');
    h.ensureDeferreds[0].resolve();
    await flush(2);
    expect(h.statusCalls.length).toBe(1);
    const oldStatus = h.statusDeferreds[0];

    const pNew = h.sb._veVoiceGovernanceRefresh('deepseek');
    h.ensureDeferreds[1].resolve();
    await flush(2);
    expect(h.statusCalls.length).toBe(2);
    const newStatus = h.statusDeferreds[1];

    newStatus.resolve({ ok: true, ready: true, credentialRef: { credentialId: 'cred_new' } });
    await pNew;
    await flush(1);
    expect(h.sb._veVoiceGovStatus.deepseek).toMatchObject({ ready: true, credentialRef: { credentialId: 'cred_new' } });
    expect(h.renderStatusCalls.length).toBe(1);
    const pendingCount = h.renderPendingCalls.length;

    oldStatus.resolve({ ok: true, ready: false, reason: 'no-api-key' });
    await pOld;
    await flush(1);
    expect(h.sb._veVoiceGovStatus.deepseek).toMatchObject({ ready: true, credentialRef: { credentialId: 'cred_new' } });
    expect(h.renderStatusCalls.length).toBe(1);
    expect(h.renderPendingCalls.length).toBe(pendingCount);
  });

  test('旧治理刷新异常晚到不得覆盖新成功状态，也不写失败文案', async function () {
    const h = makeGovSandbox({ deferEnsure: true });
    const pOld = h.sb._veVoiceGovernanceRefresh('deepseek');
    h.ensureDeferreds[0].resolve();
    await flush(2);
    expect(h.statusCalls.length).toBe(1);
    const oldStatus = h.statusDeferreds[0];

    const pNew = h.sb._veVoiceGovernanceRefresh('deepseek');
    h.ensureDeferreds[1].resolve();
    await flush(2);
    expect(h.statusCalls.length).toBe(2);
    const newStatus = h.statusDeferreds[1];

    newStatus.resolve({ ok: true, ready: true });
    await pNew;
    await flush(1);
    const pendingCount = h.renderPendingCalls.length;
    const statusRenderCount = h.renderStatusCalls.length;

    oldStatus.reject(new Error('stale status boom'));
    await pOld;
    await flush(1);
    expect(h.sb._veVoiceGovStatus.deepseek).toMatchObject({ ready: true });
    expect(h.el.textContent).toBe('initial');
    expect(h.renderPendingCalls.length).toBe(pendingCount);
    expect(h.renderStatusCalls.length).toBe(statusRenderCount);
  });

  test('旧刷新在能力元数据等待阶段被新刷新取代：旧 gate 成功/失败都不写状态/错误', async function () {
    const h = makeGovSandbox({ deferEnsure: true });
    const pOld = h.sb._veVoiceGovernanceRefresh('deepseek');
    const pNew = h.sb._veVoiceGovernanceRefresh('deepseek');
    expect(h.ensureDeferreds.length).toBe(2);

    // 新刷新先完成
    h.ensureDeferreds[1].resolve();
    await flush(1);
    expect(h.statusCalls.length).toBe(1);
    h.statusDeferreds[0].resolve({ ok: true, ready: true });
    await pNew;
    await flush(1);
    const pendingCount = h.renderPendingCalls.length;

    // 旧 gate 晚成功：不得再发状态请求
    h.ensureDeferreds[0].resolve();
    await pOld;
    await flush(1);
    expect(h.statusCalls.length).toBe(1);
    expect(h.sb._veVoiceGovStatus.deepseek).toMatchObject({ ready: true });
    expect(h.renderPendingCalls.length).toBe(pendingCount);

    // 旧 gate 晚失败：不得覆盖状态文案/渲染（用另一组验证 catch 分支）
    const h2 = makeGovSandbox({ deferEnsure: true });
    const pOld2 = h2.sb._veVoiceGovernanceRefresh('deepseek');
    const pNew2 = h2.sb._veVoiceGovernanceRefresh('deepseek');
    h2.ensureDeferreds[1].resolve();
    await flush(1);
    h2.statusDeferreds[0].resolve({ ok: true, ready: true });
    await pNew2;
    await flush(1);
    const pending2 = h2.renderPendingCalls.length;
    h2.ensureDeferreds[0].reject(new Error('caps gate stale fail'));
    await pOld2;
    await flush(1);
    expect(h2.el.textContent).toBe('initial');
    expect(h2.renderPendingCalls.length).toBe(pending2);
    expect(h2.sb._veVoiceGovStatus.deepseek).toMatchObject({ ready: true });
  });

  test('_veVoiceGovRefreshAll 同步刷新凭据设置页与检测/治理状态', function () {
    const calls = [];
    const sb = {
      console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
      Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
      isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
      setTimeout: setTimeout, clearTimeout: clearTimeout,
      state: { voiceEngine: { onlineDetect: {} } },
      document: { getElementById: function () { return { textContent: '' }; } },
      _veMarkOnlineDetectStale: function (pid) { calls.push('stale:' + pid); },
      renderVoiceEngineStep: function () { calls.push('render'); },
      _veVoiceGovernanceRefresh: function (pid) { calls.push('gov:' + pid); },
      aiCredRefresh: function () { calls.push('cred'); return Promise.resolve(); }
    };
    sb.window = sb; sb.self = sb; sb.global = sb;
    sb.voiceEngineDetectOnlineEngine = function (pid) { calls.push('detect:' + pid); };
    vm.createContext(sb);
    vm.runInContext(extractFn('_veVoiceGovRefreshAll'), sb);
    sb._veVoiceGovRefreshAll('deepseek');
    expect(calls).toContain('stale:deepseek');
    expect(calls).toContain('detect:deepseek');
    expect(calls).toContain('gov:deepseek');
    expect(calls).toContain('cred');
  });
});

// ================= M21 错误/提示脱敏 =================

function makeMessageSandbox() {
  const dom = { aiCredMessage: { textContent: '' } };
  const toasts = [];
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: {},
    document: {
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  code += '\n' + extractFn('_rokitRedactSecretText');
  code += '\n' + extractFn('_aiCredSetMessage');
  code += '\n' + extractFn('_veOpErrorText');
  code += '\n' + extractFn('_veVoiceGovToast');
  vm.runInContext(code, sb);
  return { sb: sb, dom: dom, toasts: toasts };
}

describe('M21 日志与错误信息脱敏', function () {
  test('_rokitRedactSecretText 覆盖 sk-/AKIA/Bearer/api_key:/token 等形态且保留普通文本', function () {
    const h = makeMessageSandbox();
    const r = h.sb._rokitRedactSecretText;
    expect(r('普通文本 没有密钥')).toBe('普通文本 没有密钥');
    expect(r('key sk-LEAK1234567890ABCDEF end')).toContain('[REDACTED]');
    expect(r('key sk-LEAK1234567890ABCDEF end')).not.toContain('sk-LEAK');
    expect(r('AKIA1234567890ABCDEF leaked')).not.toContain('AKIA1234567890ABCDEF');
    expect(r('Authorization: Bearer abcdefgh12345678')).not.toContain('abcdefgh12345678');
    expect(r('api_key=supersecret12345')).not.toContain('supersecret12345');
    expect(r('token: anothersecret99')).not.toContain('anothersecret99');
  });

  test('_aiCredSetMessage / _veOpErrorText / _veVoiceGovToast 输出不含明文密钥', function () {
    const h = makeMessageSandbox();
    const s1 = 'sk-LEAK1234567890ABCDEF';
    const s2 = 'Bearer abcdefgh12345678';
    const s3 = 'api_key=supersecret12345';
    const s4 = 'token: anothersecret99';

    h.sb._aiCredSetMessage('读取失败 ' + s1 + ' / ' + s2);
    expect(h.dom.aiCredMessage.textContent).toContain('[REDACTED]');
    expect(h.dom.aiCredMessage.textContent).not.toContain('sk-LEAK');
    expect(h.dom.aiCredMessage.textContent).not.toContain('abcdefgh12345678');
    expect(h.toasts[h.toasts.length - 1].msg).not.toContain('sk-LEAK');

    const errText = h.sb._veOpErrorText({
      error: { message: '保存失败 ' + s2 },
      errors: [{ field: 'api_key', message: s3 + ' and ' + s4 }]
    });
    expect(errText).toContain('[REDACTED]');
    expect(errText).not.toContain('abcdefgh12345678');
    expect(errText).not.toContain('supersecret12345');
    expect(errText).not.toContain('anothersecret99');

    h.sb._veVoiceGovToast('生命周期异常 ' + s1, true);
    const last = h.toasts[h.toasts.length - 1];
    expect(last.isErr).toBe(true);
    expect(last.msg).toContain('[REDACTED]');
    expect(last.msg).not.toContain('sk-LEAK');
  });
});

// ================= 在线语音保存/治理：M18/M20 =================

const SAVE_HELPERS = [
  '_rokitRedactSecretText', '_veOpFieldId', '_veOpEngine', '_veOpReadControl', '_veOpErrorText',
  '_veAllowedAccountTypes', '_veRequiresAccountType', '_veAccountTypeSelection',
  '_veAccountTypeForScope', '_veAccountTypeLabel', '_veMarkOnlineDetectStale',
  // P2-3（N-3）：已创建凭据的非敏感引用（重试保存配置不重复 create）。
  '_veOnlinePendingCredentialRefs', '_veNoteCreatedCredentialRef',
  '_vePendingCreatedCredentialRef', '_veClearCreatedCredentialRef',
  // P2-3（N-3 修复）：主进程权威操作状态 Renderer 适配与显式决策回退。
  '_veOnlineOpsAvailable', '_veOnlinePendingOperations', '_veOnlineOpSafeText',
  '_veOnlineApiKeyEl', '_veStorePendingOperation', '_veClearStoredPendingOperation',
  '_veOnlineOperationStateText', '_veOnlineOpDecisionHtml', '_veRunOnlineCredentialOpSave',
  '_veInvokeProviderSave', '_vePendingRefMismatch', '_veConsumeContinueApproval'
];

function makeSaveSandbox(opts) {
  opts = opts || {};
  const spies = {
    aiCredRefresh: 0,
    governanceRefresh: [],
    engineDetect: [],
    render: 0,
    localStorageWrites: 0,
    sessionStorageWrites: 0
  };
  const toasts = [];
  const dom = opts.dom || {};
  const engines = opts.engines || [];
  const state = {
    voiceEngine: Object.assign({
      kind: 'ONLINE_SERVICE', engineId: '', enginesCache: engines,
      local: { baseUrl: '', perEngine: {} },
      online: { providerId: '', apiKeyPresent: false, providerAccountTypes: {} },
      localDetect: {}, onlineDetect: {}, onlineDetectReq: {}, onlineDetectPending: {},
      onlineDetectedAt: 0, modeDetect: null, reachable: false, tested: false
    }, opts.ve || {})
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: state,
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    esc: function (s) { return String(s == null ? '' : s); },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    renderVoiceEngineStep: function () { spies.render++; },
    confirm: function () { return opts.confirm !== false; },
    aiCredRefresh: function () { spies.aiCredRefresh++; return Promise.resolve(); },
    _veVoiceGovernanceRefresh: function (pid) { spies.governanceRefresh.push(pid); },
    voiceEngineDetectOnlineEngine: function (pid) { spies.engineDetect.push(pid); },
    localStorage: {
      setItem: function () { spies.localStorageWrites++; },
      getItem: function () { return null; },
      removeItem: function () {}
    },
    sessionStorage: {
      setItem: function () { spies.sessionStorageWrites++; },
      getItem: function () { return null; },
      removeItem: function () {}
    }
  };
  sb.api = opts.api || {};
  if (opts.extraGlobals) {
    Object.keys(opts.extraGlobals).forEach(function (k) { sb[k] = opts.extraGlobals[k]; });
  }
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  const fns = opts.fns || SAVE_HELPERS;
  for (const n of fns) code += '\n' + extractFn(n);
  const winFns = opts.winFns || [];
  for (const n of winFns) code += '\n' + extractWindowFn(n);
  vm.runInContext(code, sb);
  return { sb: sb, dom: dom, toasts: toasts, spies: spies, state: state };
}

function genericEngine() {
  return {
    id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE',
    online: true, implemented: true, defaults: {},
    allowedAccountTypes: ['payg', 'subscription'],
    pilotCapabilityId: 'tts:deepseek', apiProduct: 'deepseek-tts', issuer: 'deepseek', authScheme: 'bearer'
  };
}
function qwenEngine() {
  return {
    id: 'aliyun-qwen', providerId: 'aliyun-qwen', label: 'Qwen', kind: 'ONLINE_SERVICE',
    online: true, implemented: true, defaults: {},
    allowedAccountTypes: ['payg'],
    pilotCapabilityId: 'tts:qwen', apiProduct: 'qwen-tts', issuer: 'aliyun'
  };
}
function minimaxEngine() {
  return {
    id: 'aliyun-minimax', providerId: 'aliyun-minimax', label: 'MiniMax', kind: 'ONLINE_SERVICE',
    online: true, implemented: true, defaults: {},
    allowedAccountTypes: ['payg'],
    pilotCapabilityId: 'tts:minimax-native.content', apiProduct: 'minimax-tts', issuer: 'minimax'
  };
}

describe('M20 Renderer 无凭据明文 · 保存与治理生命周期', function () {
  const SECRET = 'sk-LIVE1234567890ABCDEF';

  test('Generic 保存：提交前立即清空输入，凭据创建失败/异常不回填且提示脱敏', async function () {
    const dCreate = deferred();
    const calls = [];
    const engine = genericEngine();
    const dom = {
      veOp_deepseek_accountType: { value: 'payg' },
      veOp_deepseek_apiKey: { value: SECRET },
      veOp_deepseek_SaveBtn: { disabled: false }
    };
    const h = makeSaveSandbox({
      engines: [engine], dom: dom,
      api: {
        aiCredentialSecretInput: function (payload) { calls.push(clone(payload)); return dCreate.promise; },
        voiceOnlineProviderSave: function () { throw new Error('must not save on credential fail'); }
      },
      winFns: ['voiceOnlineGenericSaveConfig']
    });
    const p = h.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    expect(dom.veOp_deepseek_apiKey.value).toBe('');
    expect(calls.length).toBe(1);
    expect(calls[0].newSecret).toBe(SECRET);
    expect(JSON.stringify(h.state)).not.toContain(SECRET);
    expect(JSON.stringify(h.toasts)).not.toContain(SECRET);

    dCreate.resolve({ ok: false, reasonCode: 'secret_invalid sk-REASON12345678' });
    await p;
    await flush(2);
    expect(dom.veOp_deepseek_apiKey.value).toBe('');
    expect(dom.veOp_deepseek_SaveBtn.disabled).toBe(false);
    expect(JSON.stringify(h.toasts)).not.toContain('sk-REASON');
    expect(JSON.stringify(h.toasts)).toContain('[REDACTED]');
    expect(h.spies.localStorageWrites).toBe(0);
    expect(h.spies.sessionStorageWrites).toBe(0);
  });

  test('Generic 保存：凭据 IPC 异常时清空不回填、toast 脱敏、不写 Web Storage', async function () {
    const engine = genericEngine();
    const dom = {
      veOp_deepseek_accountType: { value: 'payg' },
      veOp_deepseek_apiKey: { value: SECRET },
      veOp_deepseek_SaveBtn: { disabled: false }
    };
    const h = makeSaveSandbox({
      engines: [engine], dom: dom,
      api: {
        aiCredentialSecretInput: function () { return Promise.reject(new Error('IPC boom ' + SECRET)); },
        voiceOnlineProviderSave: function () { throw new Error('must not save'); }
      },
      winFns: ['voiceOnlineGenericSaveConfig']
    });
    await h.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    await flush(3);
    expect(dom.veOp_deepseek_apiKey.value).toBe('');
    expect(dom.veOp_deepseek_SaveBtn.disabled).toBe(false);
    const allToasts = JSON.stringify(h.toasts);
    expect(allToasts).toContain('[REDACTED]');
    expect(allToasts).not.toContain(SECRET);
    expect(JSON.stringify(h.state)).not.toContain(SECRET);
    expect(h.spies.localStorageWrites).toBe(0);
    expect(h.spies.sessionStorageWrites).toBe(0);
  });

  test('Generic 保存成功：凭据创建后可保存配置（payload 不再含 apiKey），刷新凭据与治理状态', async function () {
    const dCreate = deferred();
    const dSave = deferred();
    const createCalls = [];
    const saveCalls = [];
    const engine = genericEngine();
    const dom = {
      veOp_deepseek_accountType: { value: 'payg' },
      veOp_deepseek_apiKey: { value: SECRET },
      veOp_deepseek_SaveBtn: { disabled: false }
    };
    const h = makeSaveSandbox({
      engines: [engine], dom: dom,
      api: {
        aiCredentialSecretInput: function (payload) { createCalls.push(clone(payload)); return dCreate.promise; },
        voiceOnlineProviderSave: function (pid, payload) { saveCalls.push({ pid: pid, payload: clone(payload) }); return dSave.promise; }
      },
      winFns: ['voiceOnlineGenericSaveConfig']
    });
    const p = h.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    expect(dom.veOp_deepseek_apiKey.value).toBe('');
    dCreate.resolve({ ok: true, credentialId: 'cred_new_1' });
    await flush(2);
    expect(saveCalls.length).toBe(1);
    expect(saveCalls[0].payload.apiKey).toBeUndefined();
    expect(saveCalls[0].payload.config).toBeTruthy();
    expect(h.spies.aiCredRefresh).toBe(1);

    dSave.resolve({ ok: true });
    await p;
    await flush(2);
    expect(dom.veOp_deepseek_apiKey.value).toBe('');
    expect(dom.veOp_deepseek_SaveBtn.disabled).toBe(false);
    expect(h.spies.governanceRefresh).toContain('deepseek');
    expect(h.spies.engineDetect).toContain('deepseek');
    expect(h.state.voiceEngine.onlineDetect.deepseek).toMatchObject({ stale: true, available: false });
    expect(JSON.stringify(h.toasts)).not.toContain(SECRET);
    expect(JSON.stringify(h.state)).not.toContain(SECRET);
  });

  test('Generic 旧路径（无凭据输入 IPC）：输入仍立即清空，保存异常提示脱敏且不回填', async function () {
    const dSave = deferred();
    const saveCalls = [];
    const engine = genericEngine();
    engine.pilotCapabilityId = '';
    const dom = {
      veOp_deepseek_accountType: { value: 'payg' },
      veOp_deepseek_apiKey: { value: SECRET },
      veOp_deepseek_SaveBtn: { disabled: false }
    };
    const h = makeSaveSandbox({
      engines: [engine], dom: dom,
      api: {
        voiceOnlineProviderSave: function (pid, payload) { saveCalls.push(clone(payload)); return dSave.promise; }
      },
      winFns: ['voiceOnlineGenericSaveConfig']
    });
    const p = h.sb.window.voiceOnlineGenericSaveConfig('deepseek');
    expect(dom.veOp_deepseek_apiKey.value).toBe('');
    expect(saveCalls.length).toBe(1);
    expect(saveCalls[0].apiKey).toBe(SECRET);
    expect(JSON.stringify(h.state)).not.toContain(SECRET);

    dSave.reject(new Error('save boom ' + SECRET));
    await p;
    await flush(2);
    expect(dom.veOp_deepseek_apiKey.value).toBe('');
    const allToasts = JSON.stringify(h.toasts);
    expect(allToasts).toContain('[REDACTED]');
    expect(allToasts).not.toContain(SECRET);
    expect(h.spies.localStorageWrites).toBe(0);
    expect(h.spies.sessionStorageWrites).toBe(0);
  });

  test('Qwen/MiniMax 保存：提交前清空输入，失败/异常不回填且待保存配置不含 apiKey', async function () {
    for (const spec of [
      { name: 'Qwen', engine: qwenEngine(), saveFn: 'voiceOnlineQwenSaveConfig', apiKeyId: 'veQwenApiKey', saveBtnId: 'veQwenSaveBtn', accountId: 'veOp_aliyun_qwen_accountType', saveApi: 'voiceOnlineQwenSave', pid: 'aliyun-qwen' },
      { name: 'MiniMax', engine: minimaxEngine(), saveFn: 'voiceOnlineMinimaxSaveConfig', apiKeyId: 'veMinimaxApiKey', saveBtnId: 'veMinimaxSaveBtn', accountId: 'veOp_aliyun_minimax_accountType', saveApi: 'voiceOnlineMinimaxSave', pid: 'aliyun-minimax' }
    ]) {
      const dCreate = deferred();
      const createCalls = [];
      const saveCalls = [];
      const dom = {};
      dom[spec.accountId] = { value: 'payg' };
      dom[spec.apiKeyId] = { value: SECRET };
      dom[spec.saveBtnId] = { disabled: false };
      const api = {
        aiCredentialSecretInput: function (payload) { createCalls.push(clone(payload)); return dCreate.promise; }
      };
      api[spec.saveApi] = function (payload) { saveCalls.push(clone(payload)); return Promise.resolve({ ok: true }); };
      const h = makeSaveSandbox({
        engines: [spec.engine], dom: dom, api: api, winFns: [spec.saveFn]
      });
      const p = h.sb.window[spec.saveFn]();
      expect(dom[spec.apiKeyId].value, spec.name).toBe('');
      expect(createCalls.length, spec.name).toBe(1);
      expect(createCalls[0].newSecret, spec.name).toBe(SECRET);

      dCreate.reject(new Error(spec.name + ' IPC boom ' + SECRET));
      await p;
      await flush(2);
      expect(dom[spec.apiKeyId].value, spec.name).toBe('');
      expect(dom[spec.saveBtnId].disabled, spec.name).toBe(false);
      expect(saveCalls.length, spec.name).toBe(0);
      const toastText = JSON.stringify(h.toasts);
      expect(toastText, spec.name).toContain('[REDACTED]');
      expect(toastText, spec.name).not.toContain(SECRET);
      expect(JSON.stringify(h.state), spec.name).not.toContain(SECRET);
      expect(h.spies.localStorageWrites, spec.name).toBe(0);
      expect(h.spies.sessionStorageWrites, spec.name).toBe(0);

      // 成功路径：payload 不含 apiKey，刷新凭据与治理状态
      const dCreate2 = deferred();
      const createCalls2 = [];
      const saveCalls2 = [];
      const dom2 = {};
      dom2[spec.accountId] = { value: 'payg' };
      dom2[spec.apiKeyId] = { value: SECRET };
      dom2[spec.saveBtnId] = { disabled: false };
      const api2 = {
        aiCredentialSecretInput: function (payload) { createCalls2.push(clone(payload)); return dCreate2.promise; }
      };
      api2[spec.saveApi] = function (payload) { saveCalls2.push(clone(payload)); return Promise.resolve({ ok: true }); };
      const h2 = makeSaveSandbox({
        engines: [spec.engine], dom: dom2, api: api2, winFns: [spec.saveFn]
      });
      const p2 = h2.sb.window[spec.saveFn]();
      dCreate2.resolve({ ok: true, credentialId: 'cred_ok' });
      await p2;
      await flush(3);
      expect(saveCalls2.length, spec.name).toBe(1);
      expect(saveCalls2[0].apiKey, spec.name).toBeUndefined();
      expect(saveCalls2[0].config, spec.name).toBeTruthy();
      expect(h2.spies.aiCredRefresh, spec.name).toBeGreaterThanOrEqual(1);
      expect(h2.spies.governanceRefresh, spec.name).toContain(spec.pid);
      expect(dom2[spec.apiKeyId].value, spec.name).toBe('');
      expect(JSON.stringify(h2.toasts), spec.name).not.toContain(SECRET);
    }
  });

  test('M20 静态：保存/治理/复用函数不使用 localStorage/sessionStorage 或 console 打印', function () {
    const names = [
      'voiceOnlineGenericSaveConfig', 'voiceOnlineQwenSaveConfig', 'voiceOnlineMinimaxSaveConfig',
      'voiceOnlineCreateManaged', 'voiceOnlineRotateManaged', 'voiceOnlineReuseAiCredential'
    ];
    for (const n of names) {
      const src = extractWindowFn(n);
      expect(src, n).not.toMatch(/localStorage|sessionStorage|console\./);
    }
  });
});

// ================= 处理 Managed 新建/轮换：M18/M20 =================

function makeManagedSandbox(opts) {
  opts = opts || {};
  const toasts = [];
  const calls = [];
  const refreshAllCalls = [];
  const renderPendingCalls = [];
  const dom = opts.dom || {};
  const engine = opts.engine || {
    id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE',
    online: true, implemented: true, defaults: {},
    pilotCapabilityId: 'tts:deepseek', apiProduct: 'deepseek-tts', issuer: 'deepseek', authScheme: 'bearer'
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: { voiceEngine: { enginesCache: [engine], onlineDetect: {} } },
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    _veVoiceGovPending: {},
    _veVoiceGovStatus: {},
    _veVoiceGovRefreshSeq: {},
    _veOpEngine: function () { return engine; },
    _veVoiceGovSafeId: function (vid) { return String(vid || '').replace(/[^A-Za-z0-9_-]/g, ''); },
    _veVoiceGovNewOpId: function () { return 'op_test_1'; },
    _veVoiceGovGetCap: function () { return { capabilityId: engine.pilotCapabilityId, consumerId: 'consumer_1', issuer: 'deepseek', apiProduct: 'deepseek-tts', authScheme: 'bearer', providerId: 'deepseek' }; },
    _veVoiceGovBuildPayloadBase: function () {
      if (opts.noBase) return null;
      return { capabilityId: engine.pilotCapabilityId, consumerId: 'consumer_1', issuer: 'deepseek', apiProduct: 'deepseek-tts', authScheme: 'bearer', providerId: 'deepseek' };
    },
    _veVoiceGovScopeBuilt: function () { return opts.scope || { accountType: 'payg' }; },
    _veVoiceGovFindPending: function () { return null; },
    _veVoiceGovOwnership: function () { return {}; },
    _veVoiceGovEnsureCaps: function () { return Promise.resolve(); },
    _veVoiceGovOpStateText: function () { return '执行中'; },
    _veVoiceGovHandleRecoverResult: function () { return null; },
    _veVoiceGovernanceRenderPending: function (pid) { renderPendingCalls.push(pid); },
    _veVoiceGovRefreshAll: function (pid) { refreshAllCalls.push(pid); },
    _veRequiresAccountType: function () { return !!opts.requiresAccountType; },
    _veAllowedAccountTypes: function () { return opts.allowedAccountTypes || ['payg']; }
  };
  const secretInput = deferred();
  const rawCalls = [];
  sb.api = {
    aiCredentialSecretInput: function (payload) { calls.push(clone(payload)); rawCalls.push(payload); return secretInput.promise; },
    aiCredentialRecoverOperation: function () { return Promise.resolve({ ok: true }); }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  code += '\n' + extractFn('_rokitRedactSecretText');
  code += '\n' + extractFn('_veVoiceGovSafeText');
  code += '\n' + extractFn('_veVoiceGovToast');
  code += '\n' + extractFn('_veVoiceGovReason');
  if (opts.winFns) {
    for (const n of opts.winFns) code += '\n' + extractWindowFn(n);
  } else {
    code += '\n' + extractWindowFn('voiceOnlineCreateManaged');
    code += '\n' + extractWindowFn('voiceOnlineRotateManaged');
  }
  vm.runInContext(code, sb);
  return {
    sb: sb, dom: dom, toasts: toasts, calls: calls, rawCalls: rawCalls, secretInput: secretInput,
    refreshAllCalls: refreshAllCalls, renderPendingCalls: renderPendingCalls
  };
}

describe('M20 Renderer 无凭据明文 · Managed 新建/轮换', function () {
  const SECRET = 'sk-MANAGED1234567890XYZ';

  test('新建 Managed：读取后立即清空输入，成功/失败/异常均不回填且不泄露明文', async function () {
    const dom = { veGovNewSecret_deepseek: { value: SECRET } };
    const h = makeManagedSandbox({ dom: dom });
    const p = h.sb.window.voiceOnlineCreateManaged('deepseek');
    expect(dom.veGovNewSecret_deepseek.value).toBe('');
    await flush(1);
    expect(h.calls.length).toBe(1);
    expect(h.calls[0].newSecret).toBe(SECRET);
    expect(h.calls[0].opId).toBe('op_test_1');
    expect(JSON.stringify(h.sb.state)).not.toContain(SECRET);
    expect(JSON.stringify(h.toasts)).not.toContain(SECRET);

    h.secretInput.resolve({ ok: true, credentialId: 'cred_managed_1' });
    await p;
    await flush(2);
    expect(dom.veGovNewSecret_deepseek.value).toBe('');
    expect(h.refreshAllCalls).toContain('deepseek');
    expect(h.sb._veVoiceGovPending.deepseek).toBeUndefined();
    expect(JSON.stringify(h.toasts)).not.toContain(SECRET);
    expect(JSON.stringify(h.sb.state)).not.toContain(SECRET);

    // 失败分支：reasonCode 含密钥形态也必须脱敏
    const domFail = { veGovNewSecret_deepseek: { value: SECRET } };
    const hFail = makeManagedSandbox({ dom: domFail });
    const pFail = hFail.sb.window.voiceOnlineCreateManaged('deepseek');
    expect(domFail.veGovNewSecret_deepseek.value).toBe('');
    await flush(1);
    hFail.secretInput.resolve({ ok: false, reasonCode: 'invalid sk-REASON1234567890' });
    await pFail;
    await flush(2);
    expect(domFail.veGovNewSecret_deepseek.value).toBe('');
    expect(JSON.stringify(hFail.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hFail.toasts)).not.toContain('sk-REASON');
    expect(JSON.stringify(hFail.sb._veVoiceGovPending)).not.toContain(SECRET);

    // 异常分支：错误消息含密钥形态也必须脱敏
    const domErr = { veGovNewSecret_deepseek: { value: SECRET } };
    const hErr = makeManagedSandbox({ dom: domErr });
    const pErr = hErr.sb.window.voiceOnlineCreateManaged('deepseek');
    expect(domErr.veGovNewSecret_deepseek.value).toBe('');
    await flush(1);
    hErr.secretInput.reject(new Error('create boom ' + SECRET));
    await pErr;
    await flush(2);
    expect(domErr.veGovNewSecret_deepseek.value).toBe('');
    expect(JSON.stringify(hErr.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hErr.toasts)).not.toContain(SECRET);
  });

  test('新建 Managed：账户类型缺失时也立即清空输入且不提交 IPC，提示不含明文', async function () {
    const dom = { veGovNewSecret_deepseek: { value: SECRET } };
    const h = makeManagedSandbox({
      dom: dom, requiresAccountType: true, scope: { accountType: '' }
    });
    await h.sb.window.voiceOnlineCreateManaged('deepseek');
    await flush(2);
    expect(dom.veGovNewSecret_deepseek.value).toBe('');
    expect(h.calls.length).toBe(0);
    const toastText = JSON.stringify(h.toasts);
    expect(toastText).toContain('账户类型');
    expect(toastText).not.toContain(SECRET);
    expect(JSON.stringify(h.sb.state)).not.toContain(SECRET);
  });

  test('轮换 Managed：入口立即清空输入，所有分支不回填，失败/异常提示脱敏', async function () {
    const dom = { veGovRotateSecret_deepseek: { value: SECRET } };
    const h = makeManagedSandbox({ dom: dom, winFns: ['voiceOnlineRotateManaged'] });
    h.sb._veVoiceGovStatus.deepseek = { credentialRef: { credentialId: 'cred_managed_1' } };
    const p = h.sb.window.voiceOnlineRotateManaged('deepseek');
    expect(dom.veGovRotateSecret_deepseek.value).toBe('');
    await flush(1);
    expect(h.calls.length).toBe(1);
    expect(h.calls[0]).toMatchObject({
      action: 'rotate', credentialId: 'cred_managed_1', newSecret: SECRET, opId: 'op_test_1'
    });
    h.secretInput.resolve({ ok: true, operation: { phase: 'completed' } });
    await p;
    await flush(2);
    expect(dom.veGovRotateSecret_deepseek.value).toBe('');
    expect(h.refreshAllCalls).toContain('deepseek');
    expect(h.sb._veVoiceGovPending.deepseek).toBeUndefined();
    expect(JSON.stringify(h.toasts)).not.toContain(SECRET);

    // 异常分支
    const domErr = { veGovRotateSecret_deepseek: { value: SECRET } };
    const hErr = makeManagedSandbox({ dom: domErr, winFns: ['voiceOnlineRotateManaged'] });
    hErr.sb._veVoiceGovStatus.deepseek = { credentialRef: { credentialId: 'cred_managed_1' } };
    const pErr = hErr.sb.window.voiceOnlineRotateManaged('deepseek');
    expect(domErr.veGovRotateSecret_deepseek.value).toBe('');
    await flush(1);
    hErr.secretInput.reject(new Error('rotate boom ' + SECRET));
    await pErr;
    await flush(2);
    expect(domErr.veGovRotateSecret_deepseek.value).toBe('');
    expect(JSON.stringify(hErr.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hErr.toasts)).not.toContain(SECRET);
    expect(JSON.stringify(hErr.sb._veVoiceGovPending)).not.toContain(SECRET);

    // 无凭据引用：入口仍清空输入，不提交 IPC
    const domNoCred = { veGovRotateSecret_deepseek: { value: SECRET } };
    const hNoCred = makeManagedSandbox({ dom: domNoCred, winFns: ['voiceOnlineRotateManaged'] });
    await hNoCred.sb.window.voiceOnlineRotateManaged('deepseek');
    await flush(2);
    expect(domNoCred.veGovRotateSecret_deepseek.value).toBe('');
    expect(hNoCred.calls.length).toBe(0);
    expect(JSON.stringify(hNoCred.toasts)).not.toContain(SECRET);
  });
});

// ================= 复用 AI 模型凭据：刷新与脱敏 =================

function makeReuseSandbox() {
  const toasts = [];
  const calls = [];
  const adoptInput = deferred();
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: { voiceEngine: { enginesCache: [] } },
    document: { getElementById: function () { return null; } },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    confirm: function () { return true; },
    renderVoiceEngineStep: function () { calls.push('render'); },
    _veOpEngine: function () {
      return {
        id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE',
        online: true, implemented: true, defaults: {},
        allowedAccountTypes: [],
        pilotCapabilityId: 'tts:deepseek', apiProduct: 'deepseek-tts', issuer: 'deepseek'
      };
    },
    _veCanReuseAiCredential: function () { return true; },
    _veReadScopeForReuse: function () { return { accountType: 'payg' }; },
    _veRequiresAccountType: function () { return false; },
    _veAllowedAccountTypes: function () { return []; },
    _veMarkOnlineDetectStale: function (pid) { calls.push('stale:' + pid); },
    _veVoiceGovernanceRefresh: function (pid) { calls.push('gov:' + pid); },
    aiCredRefresh: function () { calls.push('cred'); return Promise.resolve(); },
    voiceEngineDetectOnlineEngine: function (pid) { calls.push('detect:' + pid); }
  };
  sb.api = {
    aiCredentialAdoptLegacy: function () { calls.push('adopt'); return adoptInput.promise; }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  code += '\n' + extractFn('_rokitRedactSecretText');
  code += '\n' + extractWindowFn('voiceOnlineReuseAiCredential');
  vm.runInContext(code, sb);
  return { sb: sb, toasts: toasts, calls: calls, adoptInput: adoptInput };
}

describe('M18/M21 复用 AI 模型凭据', function () {
  test('复用成功后刷新凭据设置页/治理区/检测状态；失败与异常提示脱敏', async function () {
    const h = makeReuseSandbox();
    const p = h.sb.window.voiceOnlineReuseAiCredential('deepseek');
    h.adoptInput.resolve({ ok: true, credentialId: 'cred_reused_1' });
    await p;
    await flush(2);
    expect(h.calls).toContain('stale:deepseek');
    expect(h.calls).toContain('detect:deepseek');
    expect(h.calls).toContain('cred');
    expect(h.calls).toContain('gov:deepseek');
    expect(JSON.stringify(h.toasts)).toContain('cred_reused_1');

    // 失败消息含密钥形态：脱敏
    const hFail = makeReuseSandbox();
    const pFail = hFail.sb.window.voiceOnlineReuseAiCredential('deepseek');
    hFail.adoptInput.resolve({ ok: false, reasonCode: 'adopt_failed', message: 'leaked sk-REUSE1234567890' });
    await pFail;
    await flush(2);
    expect(JSON.stringify(hFail.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hFail.toasts)).not.toContain('sk-REUSE');
    expect(hFail.calls).not.toContain('cred');
    expect(hFail.calls).not.toContain('gov:deepseek');

    // 异常消息含密钥形态：脱敏
    const hErr = makeReuseSandbox();
    const pErr = hErr.sb.window.voiceOnlineReuseAiCredential('deepseek');
    hErr.adoptInput.reject(new Error('adopt boom Bearer abcdefgh12345678'));
    await pErr;
    await flush(2);
    expect(JSON.stringify(hErr.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hErr.toasts)).not.toContain('abcdefgh12345678');
  });
});

// ================= M18 检测批次/单引擎/预检时序与异常恢复 =================

const DETECT_FNS = [
  // P2-3（N-1）：检测失败/展示出口脱敏依赖真实生产脱敏函数。
  '_rokitRedactSecretText',
  // P2-3（N-4）：本地检测批次结果应用依赖真实生产 _veApplyAvailability。
  '_veApplyAvailability',
  '_veAvailabilityView', '_veOnlineStatusView', '_veOnlineStatusToDetect', '_veModeDetectInfo',
  '_veAllowedAccountTypes', '_veRequiresAccountType', '_veAccountTypeLabel', '_veAccountTypeSelection',
  '_veAccountTypeForScope', '_veAccountTypeFieldHtml', '_veOpFieldId', '_veOpEngine',
  '_veOpReadControl', '_veOpErrorText', '_veMarkOnlineDetectStale', '_aiCredRefreshOnlineVoice'
];
const DETECT_WIN_FNS = ['voiceEngineDetectOnlineEngine', 'voiceEngineDetectAllOnline', 'voiceEngineStartAvailabilityDetection'];

function makeDetectSandbox() {
  const engines = [
    { id: 'aliyun-qwen', providerId: 'aliyun-qwen', label: 'Qwen', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] },
    { id: 'aliyun-minimax', providerId: 'aliyun-minimax', label: 'MiniMax', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'subscription'] },
    { id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] }
  ];
  const callsByEngine = {};
  function makeDeferred(engineId) {
    const d = deferred();
    d.engineId = engineId;
    (callsByEngine[engineId] = callsByEngine[engineId] || []).push(d);
    return d.promise;
  }
  const dom = {
    ctrlBox: { innerHTML: '' },
    veOp_deepseek_region: { value: 'global' },
    veOp_deepseek_apiKey: { value: '' }
  };
  const toasts = [];
  const state = {
    step: 13,
    voiceEngine: {
      kind: 'ONLINE_SERVICE', engineId: 'deepseek', enginesCache: engines,
      local: { baseUrl: '', perEngine: {} },
      online: { providerId: 'deepseek', apiKeyPresent: false },
      localDetect: {}, onlineDetect: {}, onlineDetectReq: {}, onlineDetectPending: {},
      onlineDetectedAt: 0, onlineDetecting: false, onlineRedetectPending: false,
      modeDetect: null, reachable: false, tested: false
    }
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: state,
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    esc: function (s) { return String(s == null ? '' : s); },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    renderVoiceEngineStep: function () { sb._renderCalls++; },
    _renderCalls: 0, _toasts: toasts, _dom: dom,
    _callsByEngine: callsByEngine,
    _callsOf: function (id) { return callsByEngine[id] || []; }
  };
  sb.voiceEngineDetectAllLocal = function () { return Promise.resolve({}); };
  sb.api = {
    voiceOnlineQwenConfig: function () { return makeDeferred('aliyun-qwen'); },
    voiceOnlineQwenStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineMinimaxConfig: function () { return makeDeferred('aliyun-minimax'); },
    voiceOnlineMinimaxStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineProviderConfig: function (id) { return makeDeferred(id); },
    voiceOnlineProviderStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of DETECT_FNS) code += '\n' + extractFn(n);
  for (const n of DETECT_WIN_FNS) code += '\n' + extractWindowFn(n);
  vm.runInContext(code, sb);
  sb.ve = state.voiceEngine;
  return sb;
}

function successResp(config, binding, ready) {
  return {
    ok: true,
    config: config || {},
    credentialBinding: binding || null,
    status: { configured: true, ready: ready !== false, reason: ready === false ? 'policy_denied' : null }
  };
}

describe('M18 检测批次与过期/异常恢复', function () {
  test('批次进行中有新的刷新排队：先启动新一轮再渲染，不写旧结果/旧时间戳', async function () {
    const sb = makeDetectSandbox();
    const ve = sb.ve;
    const pBatch1 = sb.voiceEngineDetectAllOnline();
    const oldCalls = {
      qwen: sb._callsOf('aliyun-qwen')[0],
      minimax: sb._callsOf('aliyun-minimax')[0],
      deepseek: sb._callsOf('deepseek')[0]
    };
    sb._aiCredRefreshOnlineVoice();
    expect(ve.onlineRedetectPending).toBe(true);

    let batch1Settled = false;
    pBatch1.then(function(){ batch1Settled = true; }, function(){ batch1Settled = true; });

    // 旧批次各响应（即使成功）都已过期，批次结束应先触发新批次并重置 detectedAt
    oldCalls.qwen.resolve(successResp({ workspaceId: 'ws_stale' }, { credentialId: 'cred_stale_q' }, true));
    oldCalls.minimax.resolve(successResp({ region: 'cn' }, { credentialId: 'cred_stale_m' }, true));
    oldCalls.deepseek.resolve(successResp({ modelId: 'stale-ds' }, { credentialId: 'cred_stale_d' }, true));
    await flush(4);

    expect(sb._callsOf('aliyun-qwen').length).toBe(2);
    expect(sb._callsOf('aliyun-minimax').length).toBe(2);
    expect(sb._callsOf('deepseek').length).toBe(2);
    // IA-06：旧批次 Promise 在新批次仍 pending 时不得提前 resolve
    expect(batch1Settled).toBe(false);
    expect(ve.onlineRedetectPending).toBe(false);
    expect(ve.onlineDetecting).toBe(true);
    expect(ve.onlineDetectedAt).toBe(0);
    expect(ve.online.qwenConfig).toBeUndefined();
    expect(ve.online.providerConfigs).toBeUndefined();
    expect(ve.onlineDetect['aliyun-qwen']).toBeUndefined();
    expect(ve.onlineDetect.deepseek).toBeUndefined();
    expect(ve.onlineDetectPending.deepseek).toBe(true);

    // 检测中重复调用返回同一条链 Promise，不启动重复请求
    const pAgain = sb.voiceEngineDetectAllOnline();
    expect(pAgain).toBe(pBatch1);
    expect(sb._callsOf('aliyun-qwen').length).toBe(2);

    // 新批次最新响应提交
    sb._callsOf('aliyun-qwen')[1].resolve(successResp({ workspaceId: 'ws_fresh' }, { credentialId: 'cred_fresh_q' }, true));
    sb._callsOf('aliyun-minimax')[1].resolve(successResp({ region: 'cn' }, { credentialId: 'cred_fresh_m' }, true));
    sb._callsOf('deepseek')[1].resolve(successResp({ modelId: 'fresh-ds' }, { credentialId: 'cred_fresh_d' }, true));
    await pBatch1;
    await flush(2);
    expect(batch1Settled).toBe(true);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetectedAt).toBeGreaterThan(0);
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_fresh' });
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'fresh-ds' });
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(true);
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    expect(ve.onlineDetectPending['aliyun-minimax']).toBe(false);
    expect(ve.__onlineDetectChain).toBeUndefined();
  });

  test('检测失败/过期请求异常/重试恢复：旧异常不覆盖新成功，失败后重试可恢复', async function () {
    const sb = makeDetectSandbox();
    const ve = sb.ve;
    const pOld = sb.voiceEngineDetectOnlineEngine('deepseek');
    const pNew = sb.voiceEngineDetectOnlineEngine('deepseek');
    const dOld = sb._callsOf('deepseek')[0];
    const dNew = sb._callsOf('deepseek')[1];

    dNew.resolve(successResp({ modelId: 'new-model' }, { credentialId: 'cred_new' }, true));
    await pNew;
    await flush(1);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'new-model' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    const rendersAfterNew = sb._renderCalls;

    // 旧请求异常晚到：不得覆盖新成功状态/触发旧渲染
    dOld.reject(new Error('stale network boom sk-STALE000011112222'));
    await pOld;
    await flush(2);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'new-model' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_new' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetect.deepseek.code).toBe('configured');
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(sb._renderCalls).toBe(rendersAfterNew);

    // 最新请求失败：明确失败状态，待恢复
    const pFail = sb.voiceEngineDetectOnlineEngine('deepseek');
    const dFail = sb._callsOf('deepseek')[2];
    dFail.reject(new Error('network down'));
    await pFail;
    await flush(1);
    expect(ve.onlineDetect.deepseek.code).toBe('detect-failed');
    expect(ve.onlineDetect.deepseek.available).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.online.apiKeyPresent).toBe(false);

    // 再次重试成功恢复
    const pRecover = sb.voiceEngineDetectOnlineEngine('deepseek');
    const dRecover = sb._callsOf('deepseek')[3];
    dRecover.resolve(successResp({ modelId: 'recovered' }, { credentialId: 'cred_rec' }, true));
    await pRecover;
    await flush(1);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'recovered' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetect.deepseek.code).toBe('configured');
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.online.apiKeyPresent).toBe(true);
  });
});

// ================= M18 生成前预检与检测状态竞争 =================

function makePreflightSandbox() {
  const statusCalls = [];
  const state = {
    voiceEngine: {
      kind: 'ONLINE_SERVICE', engineId: 'deepseek',
      enginesCache: [{ id: 'deepseek', providerId: 'deepseek', kind: 'ONLINE_SERVICE', online: true, implemented: true }],
      onlineDetect: {}, onlineDetectReq: { deepseek: 1 }, onlineDetectPending: {},
      onlineDetecting: false, onlineDetectedAt: 0,
      online: { apiKeyPresent: false }, localDetect: {}, modeDetect: null
    }
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: state,
    document: { getElementById: function () { return null; } }
  };
  sb.api = {
    voiceOnlineProviderStatus: function (pid) {
      const d = deferred();
      statusCalls.push({ pid: pid, d: d });
      return d.promise;
    },
    voiceOnlineQwenStatus: function () { return Promise.resolve({ ok: true, status: {} }); },
    voiceOnlineMinimaxStatus: function () { return Promise.resolve({ ok: true, status: {} }); }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  code += '\n' + extractFn('_rokitRedactSecretText');
  code += '\n' + extractFn('_veOnlineStatusToDetect');
  code += '\n' + extractFn('_veModeDetectInfo');
  code += '\n' + extractFn('_veMarkOnlineDetectStale');
  code += '\n' + extractFn('_voicePreflightForGeneration');
  vm.runInContext(code, sb);
  return { sb: sb, state: state, ve: state.voiceEngine, statusCalls: statusCalls };
}

describe('M18 生成前预检与检测状态竞争', function () {
  test('预检等待期间新检测已启动：旧预检成功/失败均不得回写 onlineDetect/apiKeyPresent/modeDetect', async function () {
    // 旧成功 -> 新检测失败状态保持不变
    const h = makePreflightSandbox();
    const p = h.sb._voicePreflightForGeneration();
    expect(h.statusCalls.length).toBe(1);
    h.ve.onlineDetectReq.deepseek = 2;
    const newerFail = { engineId: 'deepseek', available: false, code: 'detect-failed', reason: 'newer failed', stale: false, verified: false, checkedAt: 999 };
    h.ve.onlineDetect.deepseek = newerFail;
    h.ve.online.apiKeyPresent = false;
    h.ve.modeDetect = { marker: 'newer-state' };
    h.statusCalls[0].d.resolve({ ok: true, status: { configured: true, ready: true } });
    const res = await p;
    // IA-01：被新检测取代的旧预检不得以 ok:true 放行，也不得回写共享状态
    expect(res.ok).toBe(false);
    expect(res.superseded).toBe(true);
    expect(res.code).toBe('preflight-superseded');
    expect(res.availability).toBeNull();
    expect(res.isOnline).toBe(true);
    // 共享状态不被旧响应覆盖
    expect(h.ve.onlineDetect.deepseek).toMatchObject({ code: 'detect-failed', reason: 'newer failed' });
    expect(h.ve.online.apiKeyPresent).toBe(false);
    expect(h.ve.modeDetect).toEqual({ marker: 'newer-state' });

    // 旧失败 -> 新检测成功状态保持不变
    const h2 = makePreflightSandbox();
    const p2 = h2.sb._voicePreflightForGeneration();
    h2.ve.onlineDetectReq.deepseek = 2;
    const newerOk = { engineId: 'deepseek', available: true, code: 'configured', reason: 'newer ok', stale: false, verified: false, checkedAt: 777 };
    h2.ve.onlineDetect.deepseek = newerOk;
    h2.ve.online.apiKeyPresent = true;
    h2.ve.modeDetect = { marker: 'newer-ok-state' };
    h2.statusCalls[0].d.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } });
    const res2 = await p2;
    expect(res2.ok).toBe(false);
    expect(res2.superseded).toBe(true);
    expect(res2.code).toBe('preflight-superseded');
    expect(h2.ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured', reason: 'newer ok' });
    expect(h2.ve.online.apiKeyPresent).toBe(true);
    expect(h2.ve.modeDetect).toEqual({ marker: 'newer-ok-state' });
  });

  test('最新预检仍可更新检测状态；检测异常/失败后可重试恢复', async function () {
    const h = makePreflightSandbox();
    let p = h.sb._voicePreflightForGeneration();
    h.statusCalls[0].d.resolve({ ok: true, status: { configured: true, ready: true } });
    let res = await p;
    expect(res.ok).toBe(true);
    expect(h.ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
    expect(h.ve.online.apiKeyPresent).toBe(true);
    expect(h.ve.modeDetect.online.status).toBe('available');

    // 状态 IPC 异常：明确失败且不抛出
    p = h.sb._voicePreflightForGeneration();
    h.statusCalls[1].d.reject(new Error('status IPC fail'));
    res = await p;
    expect(res.ok).toBe(false);
    expect(res.code).toBe('online-status-unavailable');
    expect(h.ve.onlineDetect.deepseek).toMatchObject({ available: false, code: 'detect-failed' });
    expect(h.ve.online.apiKeyPresent).toBe(false);

    // 状态回应非 ok：映射 detect-failed，不放宽拦截
    p = h.sb._voicePreflightForGeneration();
    h.statusCalls[2].d.resolve({ ok: false, error: { message: 'mock status fail' } });
    res = await p;
    expect(res.ok).toBe(false);
    expect(res.code).toBe('detect-failed');
    expect(h.ve.onlineDetect.deepseek).toMatchObject({ available: false, code: 'detect-failed' });
    expect(h.ve.online.apiKeyPresent).toBe(false);

    // 重试成功恢复
    p = h.sb._voicePreflightForGeneration();
    h.statusCalls[3].d.resolve({ ok: true, status: { configured: true, ready: true } });
    res = await p;
    expect(res.ok).toBe(true);
    expect(h.ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
    expect(h.ve.online.apiKeyPresent).toBe(true);
    expect(h.ve.modeDetect.online.status).toBe('available');
  });
});

// ================= IA-01 预检独立请求身份与取代保护 =================

describe('IA-01 预检独立请求身份与取代保护', function () {
  test('并发预检互不覆盖：新成功不被旧失败覆盖，新失败不被旧成功覆盖', async function () {
    const h = makePreflightSandbox();
    const pOld = h.sb._voicePreflightForGeneration();
    const pNew = h.sb._voicePreflightForGeneration();
    expect(h.statusCalls.length).toBe(2);

    h.statusCalls[1].d.resolve({ ok: true, status: { configured: true, ready: true } });
    const newRes = await pNew;
    expect(newRes.ok).toBe(true);
    expect(h.ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
    expect(h.ve.online.apiKeyPresent).toBe(true);

    h.statusCalls[0].d.reject(new Error('old preflight fail sk-OLDPRE1234567890'));
    const oldRes = await pOld;
    expect(oldRes.ok).toBe(false);
    expect(oldRes.superseded).toBe(true);
    expect(oldRes.code).toBe('preflight-superseded');
    expect(JSON.stringify(oldRes)).not.toContain('sk-OLDPRE');
    expect(h.ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
    expect(h.ve.online.apiKeyPresent).toBe(true);

    // 反向：新失败先落盘，旧成功晚到不得覆盖
    const h2 = makePreflightSandbox();
    const pOld2 = h2.sb._voicePreflightForGeneration();
    const pNew2 = h2.sb._voicePreflightForGeneration();
    expect(h2.statusCalls.length).toBe(2);
    h2.statusCalls[1].d.resolve({ ok: false, status: { configured: false, ready: false, reason: 'no-api-key' } });
    const newFail = await pNew2;
    expect(newFail.ok).toBe(false);
    const failedSnap = JSON.stringify(h2.ve.onlineDetect.deepseek);
    expect(h2.ve.online.apiKeyPresent).toBe(false);

    h2.statusCalls[0].d.resolve({ ok: true, status: { configured: true, ready: true } });
    const oldSuccess = await pOld2;
    expect(oldSuccess.ok).toBe(false);
    expect(oldSuccess.superseded).toBe(true);
    expect(oldSuccess.code).toBe('preflight-superseded');
    expect(oldSuccess.availability).toBeNull();
    expect(JSON.stringify(h2.ve.onlineDetect.deepseek)).toBe(failedSnap);
    expect(h2.ve.online.apiKeyPresent).toBe(false);
  });

  test('检测更新/模式变化/Provider 变化/引擎切换/凭据变化均使旧预检失效且不写共享状态', async function () {
    const cases = [
      {
        name: 'detection-req',
        mutate: function (h) {
          h.ve.onlineDetectReq.deepseek = 2;
          h.ve.onlineDetect.deepseek = { engineId: 'deepseek', available: false, code: 'marker', reason: 'marker', stale: false };
        }
      },
      {
        name: 'credential-stale-mark',
        mutate: function (h) { h.sb._veMarkOnlineDetectStale('deepseek'); }
      },
      {
        name: 'mode-change',
        mutate: function (h) {
          h.ve.kind = 'LOCAL_MODEL';
          h.ve.onlineDetect.deepseek = { engineId: 'deepseek', available: false, code: 'marker', reason: 'marker', stale: false };
        }
      },
      {
        name: 'provider-change',
        mutate: function (h) {
          h.ve.enginesCache[0] = Object.assign({}, h.ve.enginesCache[0], { issuer: 'other-issuer', apiProduct: 'other-product' });
          h.ve.onlineDetect.deepseek = { engineId: 'deepseek', available: false, code: 'marker', reason: 'marker', stale: false };
        }
      },
      {
        name: 'engine-switch',
        mutate: function (h) {
          h.ve.engineId = 'aliyun-qwen';
          h.ve.onlineDetect.deepseek = { engineId: 'deepseek', available: false, code: 'marker', reason: 'marker', stale: false };
        }
      }
    ];
    for (const c of cases) {
      const h = makePreflightSandbox();
      const p = h.sb._voicePreflightForGeneration();
      expect(h.statusCalls.length, c.name).toBe(1);
      c.mutate(h);
      const snap = JSON.stringify(h.ve.onlineDetect.deepseek);
      const keySnap = h.ve.online.apiKeyPresent;
      h.statusCalls[0].d.resolve({ ok: true, status: { configured: true, ready: true } });
      const res = await p;
      expect(res.ok, c.name).toBe(false);
      expect(res.superseded, c.name).toBe(true);
      expect(res.code, c.name).toBe('preflight-superseded');
      expect(res.availability, c.name).toBeNull();
      expect(JSON.stringify(h.ve.onlineDetect.deepseek), c.name).toBe(snap);
      expect(h.ve.online.apiKeyPresent, c.name).toBe(keySnap);
    }
  });

  test('预检失败/reject reason 脱敏，检测中直接拦截且不发起状态请求', async function () {
    const SECRET = 'sk-PREFLIGHT1234567890ABCDEF';
    const h = makePreflightSandbox();
    let p = h.sb._voicePreflightForGeneration();
    h.statusCalls[0].d.reject(new Error('transport boom ' + SECRET));
    let res = await p;
    expect(res.ok).toBe(false);
    expect(res.code).toBe('online-status-unavailable');
    expect(res.reason).toContain('[REDACTED]');
    expect(res.reason).not.toContain(SECRET);
    expect(h.ve.onlineDetect.deepseek.reason).toContain('[REDACTED]');
    expect(h.ve.onlineDetect.deepseek.reason).not.toContain(SECRET);

    const h2 = makePreflightSandbox();
    p = h2.sb._voicePreflightForGeneration();
    h2.statusCalls[0].d.resolve({ ok: false, error: { message: 'bad api_key=' + SECRET } });
    res = await p;
    expect(res.ok).toBe(false);
    expect(res.code).toBe('detect-failed');
    expect(res.reason).not.toContain(SECRET);
    expect(res.reason).toContain('[REDACTED]');
    expect(h2.ve.onlineDetect.deepseek.reason).not.toContain(SECRET);

    const h3 = makePreflightSandbox();
    h3.ve.onlineDetecting = true;
    res = await h3.sb._voicePreflightForGeneration();
    expect(res.ok).toBe(false);
    expect(res.code).toBe('online-detecting');
    expect(h3.statusCalls.length).toBe(0);
    h3.ve.onlineDetecting = false;
    h3.ve.onlineDetectPending.deepseek = true;
    res = await h3.sb._voicePreflightForGeneration();
    expect(res.code).toBe('online-detecting');
    expect(h3.statusCalls.length).toBe(0);
  });
});

// ================= IA-02 / IA-03 保存与 Managed 明文生命周期 =================

function iaProviderSpecs() {
  return [
    {
      name: 'Generic', pid: 'deepseek', saveFn: 'voiceOnlineGenericSaveConfig',
      engine: genericEngine, apiKeyId: 'veOp_deepseek_apiKey', btnId: 'veOp_deepseek_SaveBtn',
      accountId: 'veOp_deepseek_accountType', saveApi: 'voiceOnlineProviderSave',
      call: function (sb) { return sb.window.voiceOnlineGenericSaveConfig('deepseek'); }
    },
    {
      name: 'Qwen', pid: 'aliyun-qwen', saveFn: 'voiceOnlineQwenSaveConfig',
      engine: qwenEngine, apiKeyId: 'veQwenApiKey', btnId: 'veQwenSaveBtn',
      accountId: 'veOp_aliyun_qwen_accountType', saveApi: 'voiceOnlineQwenSave',
      call: function (sb) { return sb.window.voiceOnlineQwenSaveConfig(); }
    },
    {
      name: 'MiniMax', pid: 'aliyun-minimax', saveFn: 'voiceOnlineMinimaxSaveConfig',
      engine: minimaxEngine, apiKeyId: 'veMinimaxApiKey', btnId: 'veMinimaxSaveBtn',
      accountId: 'veOp_aliyun_minimax_accountType', saveApi: 'voiceOnlineMinimaxSave',
      call: function (sb) { return sb.window.voiceOnlineMinimaxSaveConfig(); }
    }
  ];
}

async function iaRunProviderSaveSuite(spec) {
  const SECRET = 'sk-IA02SECRET1234567890ABCDEF';
  function makeDom(key) {
    const dom = {};
    dom[spec.accountId] = { value: 'payg' };
    dom[spec.apiKeyId] = { value: key === undefined ? SECRET : key };
    dom[spec.btnId] = { disabled: false };
    return dom;
  }
  function savePayloadArg(a, b) { return b !== undefined ? b : a; }

  // 1) 凭据 IPC 同步抛出：按钮恢复、明确脱敏提示、不调用配置保存、IPC 对象引用已释放
  {
    const dom = makeDom();
    const rawCred = [];
    let saveCalls = 0;
    const api = {
      aiCredentialSecretInput: function (payload) { rawCred.push(payload); throw new Error('sync cred throw ' + SECRET); }
    };
    api[spec.saveApi] = function () { saveCalls++; return Promise.resolve({ ok: true }); };
    const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
    await spec.call(h.sb);
    await flush(2);
    expect(dom[spec.apiKeyId].value, spec.name + ' sync cred input').toBe('');
    expect(dom[spec.btnId].disabled, spec.name + ' sync cred btn').toBe(false);
    expect(saveCalls, spec.name + ' sync cred save').toBe(0);
    expect(rawCred.length, spec.name + ' raw cred').toBe(1);
    expect(rawCred[0].newSecret, spec.name + ' raw cred released').toBeUndefined();
    const toastText = JSON.stringify(h.toasts);
    expect(toastText, spec.name + ' sync cred toast').toContain('在线语音凭据保存异常');
    expect(toastText, spec.name + ' sync cred redacted').toContain('[REDACTED]');
    expect(toastText, spec.name + ' sync cred secret').not.toContain(SECRET);
    expect(JSON.stringify(h.state), spec.name + ' sync cred state').not.toContain(SECRET);
    expect(h.spies.localStorageWrites, spec.name + ' sync cred ls').toBe(0);
    expect(h.spies.sessionStorageWrites, spec.name + ' sync cred ss').toBe(0);
  }

  // 2) 配置保存 IPC 同步抛出（凭据已创建）：按钮恢复、提示脱敏
  {
    const dom = makeDom();
    const rawSave = [];
    const api = {
      aiCredentialSecretInput: function (payload) { return Promise.resolve({ ok: true, credentialId: 'cred_ok' }); }
    };
    api[spec.saveApi] = function (a, b) { rawSave.push(savePayloadArg(a, b)); throw new Error('sync save throw ' + SECRET); };
    const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
    await spec.call(h.sb);
    await flush(3);
    expect(dom[spec.apiKeyId].value, spec.name + ' sync save input').toBe('');
    expect(dom[spec.btnId].disabled, spec.name + ' sync save btn').toBe(false);
    expect(rawSave.length, spec.name + ' sync save calls').toBe(1);
    expect(rawSave[0].apiKey, spec.name + ' sync save no apiKey').toBeUndefined();
    const toastText = JSON.stringify(h.toasts);
    // P2-3（N-3）：凭据已创建，仅配置保存失败 → 明确部分成功语义与可重试提示（不是凭据失败）。
    expect(toastText, spec.name + ' sync save toast').toContain('凭据已保存，但在线语音配置保存失败');
    expect(toastText, spec.name + ' sync save retry hint').toContain('可以重试配置保存，不需要重新创建凭据');
    expect(toastText, spec.name + ' sync save redacted').toContain('[REDACTED]');
    expect(toastText, spec.name + ' sync save secret').not.toContain(SECRET);
    expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' sync save partial stale').toMatchObject({ stale: true, available: false });
  }

  // 3) 异步失败：凭据 reject 与配置保存 reject 均恢复按钮、脱敏提示
  {
    const dom = makeDom();
    const api = {
      aiCredentialSecretInput: function () { return Promise.reject(new Error('async cred fail ' + SECRET)); }
    };
    api[spec.saveApi] = function () { throw new Error('must not save'); };
    const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
    await spec.call(h.sb);
    await flush(3);
    expect(dom[spec.apiKeyId].value, spec.name + ' async cred input').toBe('');
    expect(dom[spec.btnId].disabled, spec.name + ' async cred btn').toBe(false);
    const toastText = JSON.stringify(h.toasts);
    expect(toastText, spec.name + ' async cred toast').toContain('[REDACTED]');
    expect(toastText, spec.name + ' async cred secret').not.toContain(SECRET);
  }
  {
    const dom = makeDom();
    const api = {
      aiCredentialSecretInput: function () { return Promise.resolve({ ok: true, credentialId: 'cred_ok' }); }
    };
    api[spec.saveApi] = function () { return Promise.reject(new Error('async save fail ' + SECRET)); };
    const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
    await spec.call(h.sb);
    await flush(3);
    expect(dom[spec.btnId].disabled, spec.name + ' async save btn').toBe(false);
    const toastText = JSON.stringify(h.toasts);
    // P2-3（N-3）：凭据已创建，仅配置保存失败 → 明确部分成功语义与可重试提示。
    expect(toastText, spec.name + ' async save toast').toContain('凭据已保存，但在线语音配置保存失败');
    expect(toastText, spec.name + ' async save retry hint').toContain('可以重试配置保存，不需要重新创建凭据');
    expect(toastText, spec.name + ' async save redacted').toContain('[REDACTED]');
    expect(toastText, spec.name + ' async save secret').not.toContain(SECRET);
    expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' async save partial stale').toMatchObject({ stale: true, available: false });
  }

  // 4) 校验失败：凭据校验失败与配置校验失败均明确失败提示、恢复按钮、不假装成功
  {
    const dom = makeDom();
    let saveCalls = 0;
    const api = {
      aiCredentialSecretInput: function () { return Promise.resolve({ ok: false, reasonCode: 'validation_failed ' + SECRET }); }
    };
    api[spec.saveApi] = function () { saveCalls++; return Promise.resolve({ ok: true }); };
    const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
    await spec.call(h.sb);
    await flush(3);
    expect(dom[spec.btnId].disabled, spec.name + ' validation cred btn').toBe(false);
    expect(saveCalls, spec.name + ' validation cred save').toBe(0);
    const toastText = JSON.stringify(h.toasts);
    expect(toastText, spec.name + ' validation cred toast').toContain('在线语音凭据保存失败');
    expect(toastText, spec.name + ' validation cred redacted').toContain('[REDACTED]');
    expect(toastText, spec.name + ' validation cred secret').not.toContain(SECRET);
  }
  {
    const dom = makeDom();
    const api = {
      aiCredentialSecretInput: function () { return Promise.resolve({ ok: true, credentialId: 'cred_ok' }); }
    };
    api[spec.saveApi] = function () {
      return Promise.resolve({
        ok: false,
        error: { message: 'invalid config ' + SECRET },
        errors: [{ field: 'region', message: 'bad region' }]
      });
    };
    const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
    await spec.call(h.sb);
    await flush(3);
    expect(dom[spec.btnId].disabled, spec.name + ' validation save btn').toBe(false);
    const toastText = JSON.stringify(h.toasts);
    expect(toastText, spec.name + ' validation save toast').toContain('凭据已保存，但在线语音配置保存失败');
    expect(toastText, spec.name + ' validation save retry hint').toContain('可以重试配置保存，不需要重新创建凭据');
    expect(toastText, spec.name + ' validation save redacted').toContain('[REDACTED]');
    expect(toastText, spec.name + ' validation save secret').not.toContain(SECRET);
    // P2-3（N-3）：配置校验失败属部分成功（凭据已保存），旧检测必须标记失效而非当作全成功/无状态。
    expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' validation save partial stale').toMatchObject({ stale: true, available: false });
  }

  // 5) 成功：输入清空、按钮恢复、配置 payload 不含 apiKey、刷新与检测触发、无明文落 state/toast
  {
    const dom = makeDom();
    const rawCred = [];
    const rawSave = [];
    const api = {
      aiCredentialSecretInput: function (payload) { rawCred.push(payload); return Promise.resolve({ ok: true, credentialId: 'cred_ok' }); }
    };
    api[spec.saveApi] = function (a, b) { rawSave.push(savePayloadArg(a, b)); return Promise.resolve({ ok: true }); };
    const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
    await spec.call(h.sb);
    await flush(3);
    expect(dom[spec.apiKeyId].value, spec.name + ' success input').toBe('');
    expect(dom[spec.btnId].disabled, spec.name + ' success btn').toBe(false);
    expect(rawCred.length, spec.name + ' success cred calls').toBe(1);
    expect(rawCred[0].newSecret, spec.name + ' success cred released').toBeUndefined();
    expect(rawSave.length, spec.name + ' success save calls').toBe(1);
    expect(rawSave[0].apiKey, spec.name + ' success no apiKey').toBeUndefined();
    expect(rawSave[0].config, spec.name + ' success config').toBeTruthy();
    expect(h.spies.aiCredRefresh, spec.name + ' success aiCredRefresh').toBeGreaterThanOrEqual(1);
    expect(h.spies.governanceRefresh, spec.name + ' success governance').toContain(spec.pid);
    expect(h.spies.engineDetect, spec.name + ' success detect').toContain(spec.pid);
    expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' success stale marked').toMatchObject({ stale: true });
    expect(JSON.stringify(h.toasts), spec.name + ' success toast secret').not.toContain(SECRET);
    expect(JSON.stringify(h.state), spec.name + ' success state secret').not.toContain(SECRET);
  }
}

describe('IA-02 三 Provider 保存入口同步/异步/校验/成功分支一致性', function () {
  for (const spec of iaProviderSpecs()) {
    test(spec.name + '：同步抛错、异步失败、校验失败、成功均恢复按钮并脱敏提示', async function () {
      await iaRunProviderSaveSuite(spec);
    });
  }
});

describe('IA-03 保存与 Managed 明文引用及时释放', function () {
  test('三 Provider：凭据发送对象 newSecret 与旧路径保存 payload.apiKey 在 IPC 调用后立即释放', async function () {
    const SECRET = 'sk-IA03RELEASE1234567890ABCDEF';
    for (const spec of iaProviderSpecs()) {
      // 凭据路径：IPC 调用返回后立即删除 newSecret（无需等待 Promise 完成）
      const dCred = deferred();
      const rawCred = [];
      let saveCalls = 0;
      const dom1 = {};
      dom1[spec.accountId] = { value: 'payg' };
      dom1[spec.apiKeyId] = { value: SECRET };
      dom1[spec.btnId] = { disabled: false };
      const api1 = {
        aiCredentialSecretInput: function (payload) { rawCred.push(payload); return dCred.promise; }
      };
      api1[spec.saveApi] = function () { saveCalls++; return Promise.resolve({ ok: true }); };
      const h1 = makeSaveSandbox({ engines: [spec.engine()], dom: dom1, api: api1, winFns: [spec.saveFn] });
      const p1 = spec.call(h1.sb);
      expect(rawCred.length, spec.name + ' cred called').toBe(1);
      expect(rawCred[0].newSecret, spec.name + ' cred tx released immediately').toBeUndefined();
      dCred.resolve({ ok: false, reasonCode: 'cred_denied' });
      await p1;
      await flush(2);
      expect(rawCred[0].newSecret, spec.name + ' cred stays released').toBeUndefined();
      expect(saveCalls, spec.name + ' cred fail no save').toBe(0);
      expect(JSON.stringify(h1.toasts), spec.name + ' cred toast').not.toContain(SECRET);
      expect(JSON.stringify(h1.state), spec.name + ' cred state').not.toContain(SECRET);

      // 旧路径（无凭据输入）：配置保存 IPC 调用返回后立即删除 payload.apiKey
      const dSave = deferred();
      const rawSave = [];
      const dom2 = {};
      dom2[spec.accountId] = { value: 'payg' };
      dom2[spec.apiKeyId] = { value: SECRET };
      dom2[spec.btnId] = { disabled: false };
      const oldEngine = spec.engine();
      oldEngine.pilotCapabilityId = '';
      const api2 = {
        aiCredentialSecretInput: function () { throw new Error('must not use credential input'); }
      };
      api2[spec.saveApi] = function (a, b) {
        rawSave.push(b !== undefined ? b : a);
        return dSave.promise;
      };
      const h2 = makeSaveSandbox({ engines: [oldEngine], dom: dom2, api: api2, winFns: [spec.saveFn] });
      const p2 = spec.call(h2.sb);
      expect(dom2[spec.apiKeyId].value, spec.name + ' old input cleared').toBe('');
      expect(rawSave.length, spec.name + ' old save called').toBe(1);
      expect(rawSave[0].apiKey, spec.name + ' old apiKey released immediately').toBeUndefined();
      dSave.reject(new Error('old save fail ' + SECRET));
      await p2;
      await flush(2);
      expect(rawSave[0].apiKey, spec.name + ' old apiKey stays released').toBeUndefined();
      expect(dom2[spec.btnId].disabled, spec.name + ' old save btn restored').toBe(false);
      expect(JSON.stringify(h2.toasts), spec.name + ' old toast').not.toContain(SECRET);
      expect(JSON.stringify(h2.state), spec.name + ' old state').not.toContain(SECRET);
    }
  });

  test('Managed Create/Rotate：真实生产 helper 下 IPC 对象 newSecret 调用后立即释放且失败不残留', async function () {
    const SECRET = 'sk-IA03MANAGED1234567890XYZ';
    const domC = { veGovNewSecret_deepseek: { value: SECRET } };
    const hC = makeManagedSandbox({ dom: domC });
    const pC = hC.sb.window.voiceOnlineCreateManaged('deepseek');
    await flush(1);
    expect(domC.veGovNewSecret_deepseek.value).toBe('');
    expect(hC.rawCalls.length).toBe(1);
    expect(hC.rawCalls[0].newSecret).toBeUndefined();
    hC.secretInput.resolve({ ok: false, reasonCode: 'create_fail ' + SECRET });
    await pC;
    await flush(2);
    expect(hC.rawCalls[0].newSecret).toBeUndefined();
    expect(JSON.stringify(hC.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hC.toasts)).not.toContain(SECRET);
    expect(JSON.stringify(hC.sb.state)).not.toContain(SECRET);
    expect(JSON.stringify(hC.sb._veVoiceGovPending)).not.toContain(SECRET);

    const domR = { veGovRotateSecret_deepseek: { value: SECRET } };
    const hR = makeManagedSandbox({ dom: domR, winFns: ['voiceOnlineRotateManaged'] });
    hR.sb._veVoiceGovStatus.deepseek = { credentialRef: { credentialId: 'cred_managed_1' } };
    const pR = hR.sb.window.voiceOnlineRotateManaged('deepseek');
    await flush(1);
    expect(domR.veGovRotateSecret_deepseek.value).toBe('');
    expect(hR.rawCalls.length).toBe(1);
    expect(hR.rawCalls[0].newSecret).toBeUndefined();
    hR.secretInput.reject(new Error('rotate fail ' + SECRET));
    await pR;
    await flush(2);
    expect(hR.rawCalls[0].newSecret).toBeUndefined();
    expect(JSON.stringify(hR.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hR.toasts)).not.toContain(SECRET);
    expect(JSON.stringify(hR.sb.state)).not.toContain(SECRET);
    expect(JSON.stringify(hR.sb._veVoiceGovPending)).not.toContain(SECRET);
  });
});

// ================= IA-04 Renderer 用户可见错误出口统一脱敏 =================

describe('IA-04 Renderer 错误展示出口脱敏覆盖', function () {
  const SECRET = 'sk-IA04EXIT1234567890ABCDEF';

  test('Generic/Qwen/MiniMax clear-key catch 与刷新音色/克隆/移除 catch 均脱敏', async function () {
    for (const spec of [
      { name: 'Generic', fn: 'voiceOnlineGenericClearKey', api: 'voiceOnlineProviderClearKey', arg: 'deepseek', extraArgs: ['deepseek'] },
      { name: 'Qwen', fn: 'voiceOnlineQwenClearKey', api: 'voiceOnlineQwenClearKey', arg: undefined, extraArgs: [] },
      { name: 'MiniMax', fn: 'voiceOnlineMinimaxClearKey', api: 'voiceOnlineMinimaxClearKey', arg: undefined, extraArgs: [] }
    ]) {
      const api = {};
      api[spec.api] = function () { return Promise.reject(new Error('clear fail ' + SECRET)); };
      const h = makeSaveSandbox({ api: api, winFns: [spec.fn] });
      if (spec.arg !== undefined) h.sb.window[spec.fn](spec.arg);
      else h.sb.window[spec.fn]();
      await flush(3);
      const toastText = JSON.stringify(h.toasts);
      expect(toastText, spec.name + ' clear-key redacted').toContain('[REDACTED]');
      expect(toastText, spec.name + ' clear-key secret').not.toContain(SECRET);
    }

    // 刷新音色列表 catch
    {
      const h = makeSaveSandbox({
        api: { voiceOnlineVoicesList: function () { return Promise.reject(new Error('voices fail ' + SECRET)); } },
        winFns: ['voiceOnlineGenericRefreshVoices']
      });
      h.sb.window.voiceOnlineGenericRefreshVoices('deepseek');
      await flush(3);
      expect(JSON.stringify(h.toasts)).toContain('[REDACTED]');
      expect(JSON.stringify(h.toasts)).not.toContain(SECRET);
    }
    // 移除克隆音色 catch
    {
      const h = makeSaveSandbox({
        api: { voiceOnlineVoiceDelete: function () { return Promise.reject(new Error('delete fail ' + SECRET)); } },
        winFns: ['voiceOnlineGenericDeleteVoice']
      });
      h.sb.window.voiceOnlineGenericDeleteVoice('deepseek', 'voice_1');
      await flush(3);
      expect(JSON.stringify(h.toasts)).toContain('[REDACTED]');
      expect(JSON.stringify(h.toasts)).not.toContain(SECRET);
    }
    // 声音克隆 catch（FileReader Mock 驱动真实生产函数）
    {
      const engine = genericEngine();
      engine.cloneSpec = { supported: true, maxBytes: 1024 * 1024 };
      const dom = {
        veOp_deepseek_CloneFile: { files: [{ name: 'ref.wav', size: 10 }], value: 'ref.wav' },
        veOp_deepseek_CloneConsent: { checked: true },
        veOp_deepseek_CloneName: { value: 'clone1' },
        veOp_deepseek_CloneBtn: { disabled: false }
      };
      class FakeFileReader {
        constructor() { this.result = 'data:audio/wav;base64,QUJD'; this.onload = null; this.onerror = null; }
        readAsDataURL() {
          const self = this;
          Promise.resolve().then(function () { if (self.onload) self.onload(); });
        }
      }
      const h = makeSaveSandbox({
        engines: [engine], dom: dom,
        api: { voiceOnlineVoiceClone: function () { return Promise.reject(new Error('clone fail ' + SECRET)); } },
        extraGlobals: { FileReader: FakeFileReader },
        winFns: ['voiceOnlineGenericCloneVoice']
      });
      h.sb.window.voiceOnlineGenericCloneVoice('deepseek');
      await flush(5);
      expect(dom.veOp_deepseek_CloneBtn.disabled).toBe(false);
      expect(JSON.stringify(h.toasts)).toContain('[REDACTED]');
      expect(JSON.stringify(h.toasts)).not.toContain(SECRET);
    }
  });

  test('_voiceShowBlockedReason 展示层对 reason/hint 再次脱敏', function () {
    let modalArg = null;
    const h = makeSaveSandbox({
      fns: ['_rokitRedactSecretText', '_voiceShowBlockedReason'],
      extraGlobals: {
        confirmModal: function (o) { modalArg = o; return Promise.resolve(false); },
        _voiceGoEngineStepAndMaybeDetect: function () {}
      }
    });
    h.sb._voiceShowBlockedReason({
      reason: '生成失败 ' + SECRET,
      hint: 'api key: abcdef12345678 / Bearer xyz98765'
    });
    expect(modalArg).toBeTruthy();
    expect(modalArg.body).toContain('[REDACTED]');
    expect(modalArg.body).not.toContain(SECRET);
    expect(modalArg.body).not.toContain('abcdef12345678');
    expect(modalArg.body).not.toContain('xyz98765');
  });
});

// ================= IA-05 脱敏规则边界 =================

describe('IA-05 脱敏规则覆盖与误删边界', function () {
  test('覆盖 JSON 引号键/大小写/短 token/空格键名/短 sk-/小写 akia/嵌套字符串化 JSON/多 Key', function () {
    const h = makeMessageSandbox();
    const r = h.sb._rokitRedactSecretText;
    const cases = [
      ['{"apiKey":"plain-secret-value-123"}', 'plain-secret-value-123'],
      ['{"api_key": "json-secret-value"}', 'json-secret-value'],
      ['{"token":"tok-value-999"}', 'tok-value-999'],
      ['authorization: bearer abcdefgh12345678', 'abcdefgh12345678'],
      ['Bearer abc123', 'abc123'],
      ['api key: plainsecret123', 'plainsecret123'],
      ['key sk-abc123 end', 'sk-abc123'],
      ['lower akia1234567890abcdef end', 'akia1234567890abcdef'],
      ['{"error":{"message":"fail","apiKey":"nested-secret-777"}}', 'nested-secret-777'],
      ['payload {"error":{"message":"fail","apiKey":"ds-nested-secret-888"}}', 'ds-nested-secret-888']
    ];
    for (const [input, secret] of cases) {
      const out = r(input);
      expect(out, input).toContain('[REDACTED]');
      expect(out, input).not.toContain(secret);
    }
    const multi = r('api_key=one12345 token: two67890 sk-MULTI1234567890');
    expect(multi).not.toContain('one12345');
    expect(multi).not.toContain('two67890');
    expect(multi).not.toContain('sk-MULTI1234567890');
    expect(multi.match(/\[REDACTED\]/g).length).toBeGreaterThanOrEqual(3);
  });

  test('不误删普通文本（desk-organization-update / mysecret= / 普通 JSON）且保持可读', function () {
    const h = makeMessageSandbox();
    const r = h.sb._rokitRedactSecretText;
    expect(r('desk-organization-update completed')).toBe('desk-organization-update completed');
    expect(r('mysecret=keepme')).toBe('mysecret=keepme');
    expect(r('{"mysecret":"keepme2"}')).toBe('{"mysecret":"keepme2"}');
    expect(r('普通文本 没有密钥')).toBe('普通文本 没有密钥');
  });
});

// ================= IA-06 检测批次链与 Promise 完成语义 =================

describe('IA-06 检测批次链、pending 重检与首次检测完成语义', function () {
  test('连续两轮 pending 重检：整条链等待最后一轮，最终状态/时间戳/pending/渲染一致', async function () {
    const sb = makeDetectSandbox();
    const ve = sb.ve;
    const renderSnaps = [];
    sb.renderVoiceEngineStep = function () {
      sb._renderCalls++;
      renderSnaps.push({
        detecting: ve.onlineDetecting,
        detectedAt: ve.onlineDetectedAt,
        pending: Object.assign({}, ve.onlineDetectPending)
      });
    };
    let settled = false;
    const pChain = sb.voiceEngineDetectAllOnline();
    pChain.then(function () { settled = true; }, function () { settled = true; });
    expect(sb._callsOf('aliyun-qwen').length).toBe(1);
    expect(sb.voiceEngineDetectAllOnline()).toBe(pChain);
    expect(sb._callsOf('aliyun-qwen').length).toBe(1);

    // 第一轮期间排队重检
    sb._aiCredRefreshOnlineVoice();
    expect(ve.onlineRedetectPending).toBe(true);
    sb._callsOf('aliyun-qwen')[0].resolve(successResp({ workspaceId: 'ws_stale_1' }, { credentialId: 'c1' }, true));
    sb._callsOf('aliyun-minimax')[0].resolve(successResp({ region: 'cn' }, { credentialId: 'm1' }, true));
    sb._callsOf('deepseek')[0].resolve(successResp({ modelId: 'ds_stale_1' }, { credentialId: 'd1' }, true));
    await flush(4);

    expect(sb._callsOf('aliyun-qwen').length).toBe(2);
    expect(sb._callsOf('aliyun-minimax').length).toBe(2);
    expect(sb._callsOf('deepseek').length).toBe(2);
    expect(settled).toBe(false);
    expect(ve.onlineDetecting).toBe(true);
    expect(ve.onlineDetectedAt).toBe(0);
    expect(ve.online.qwenConfig).toBeUndefined();

    // 第二轮期间再次排队重检
    sb._aiCredRefreshOnlineVoice();
    expect(ve.onlineRedetectPending).toBe(true);
    sb._callsOf('aliyun-qwen')[1].resolve(successResp({ workspaceId: 'ws_stale_2' }, { credentialId: 'c2' }, true));
    sb._callsOf('aliyun-minimax')[1].resolve(successResp({ region: 'cn' }, { credentialId: 'm2' }, true));
    sb._callsOf('deepseek')[1].resolve(successResp({ modelId: 'ds_stale_2' }, { credentialId: 'd2' }, true));
    await flush(4);

    expect(sb._callsOf('aliyun-qwen').length).toBe(3);
    expect(sb._callsOf('aliyun-minimax').length).toBe(3);
    expect(sb._callsOf('deepseek').length).toBe(3);
    expect(settled).toBe(false);
    expect(ve.onlineDetecting).toBe(true);
    expect(ve.onlineDetectedAt).toBe(0);
    expect(ve.onlineDetectPending.deepseek).toBe(true);
    expect(ve.online.providerConfigs).toBeUndefined();

    // 第三轮最终响应
    sb._callsOf('aliyun-qwen')[2].resolve(successResp({ workspaceId: 'ws_final' }, { credentialId: 'cf' }, true));
    sb._callsOf('aliyun-minimax')[2].resolve(successResp({ region: 'cn' }, { credentialId: 'mf' }, true));
    sb._callsOf('deepseek')[2].resolve(successResp({ modelId: 'ds_final' }, { credentialId: 'df' }, true));
    await pChain;
    await flush(2);

    expect(settled).toBe(true);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetectedAt).toBeGreaterThan(0);
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_final' });
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'ds_final' });
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(true);
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    expect(ve.onlineDetectPending['aliyun-minimax']).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.__onlineDetectChain).toBeUndefined();
    expect(renderSnaps.length).toBeGreaterThan(0);
    const lastSnap = renderSnaps[renderSnaps.length - 1];
    expect(lastSnap.detecting).toBe(false);
    expect(lastSnap.detectedAt).toBeGreaterThan(0);
    expect(lastSnap.pending['aliyun-qwen']).toBe(false);
    expect(lastSnap.pending['aliyun-minimax']).toBe(false);
    expect(lastSnap.pending.deepseek).toBe(false);
    expect(renderSnaps.some(function (s) { return s.detecting === true && s.detectedAt === 0; })).toBe(true);
  });

  test('首次可用性检测 initialDetecting 等待整条批次链；重复调用返回同一 Promise', async function () {
    const sb = makeDetectSandbox();
    const ve = sb.ve;
    const localDone = deferred();
    sb.voiceEngineDetectAllLocal = function () { return localDone.promise; };
    let initSettled = false;
    const pInit = sb.voiceEngineStartAvailabilityDetection();
    pInit.then(function () { initSettled = true; }, function () { initSettled = true; });
    expect(ve.initialDetecting).toBe(true);
    expect(ve.onlineDetecting).toBe(true);
    expect(sb.voiceEngineStartAvailabilityDetection()).toBe(pInit);

    // 本地检测先完成，仅剩在线链
    localDone.resolve({});
    await flush(1);
    expect(ve.initialDetecting).toBe(true);
    expect(initSettled).toBe(false);

    sb._aiCredRefreshOnlineVoice();
    sb._callsOf('aliyun-qwen')[0].resolve(successResp({ workspaceId: 'ws_stale' }, { credentialId: 'c1' }, true));
    sb._callsOf('aliyun-minimax')[0].resolve(successResp({ region: 'cn' }, { credentialId: 'm1' }, true));
    sb._callsOf('deepseek')[0].resolve(successResp({ modelId: 'ds_stale' }, { credentialId: 'd1' }, true));
    await flush(4);

    expect(sb._callsOf('aliyun-qwen').length).toBe(2);
    expect(ve.initialDetecting).toBe(true);
    expect(ve.onlineDetecting).toBe(true);
    expect(ve.onlineDetectedAt).toBe(0);
    expect(initSettled).toBe(false);

    sb._callsOf('aliyun-qwen')[1].resolve(successResp({ workspaceId: 'ws_fresh' }, { credentialId: 'cf' }, true));
    sb._callsOf('aliyun-minimax')[1].resolve(successResp({ region: 'cn' }, { credentialId: 'mf' }, true));
    sb._callsOf('deepseek')[1].resolve(successResp({ modelId: 'ds_fresh' }, { credentialId: 'df' }, true));
    await pInit;
    await flush(2);

    expect(initSettled).toBe(true);
    expect(ve.initialDetecting).toBe(false);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetectedAt).toBeGreaterThan(0);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    expect(ve.onlineDetectPending['aliyun-minimax']).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_fresh' });
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'ds_fresh' });
  });

  test('批次内单引擎同步抛错：异常仍完成收尾并清理本批 pending，可再次检测恢复', async function () {
    const sb = makeDetectSandbox();
    const ve = sb.ve;
    const orig = sb.voiceEngineDetectOnlineEngine;
    sb.voiceEngineDetectOnlineEngine = function (id) {
      if (id === 'deepseek') {
        orig(id); // 先真实启动（pending=true/req 递增）再同步抛出
        throw new Error('sync batch boom sk-BATCH1234567890');
      }
      return orig(id);
    };
    const p = sb.voiceEngineDetectAllOnline();
    sb._callsOf('aliyun-qwen')[0].resolve(successResp({ workspaceId: 'ws_ok' }, { credentialId: 'cq' }, true));
    sb._callsOf('aliyun-minimax')[0].resolve(successResp({ region: 'cn' }, { credentialId: 'cm' }, true));
    await p;
    await flush(2);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetectedAt).toBeGreaterThan(0);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    expect(ve.onlineDetectPending['aliyun-minimax']).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(true);
    expect(ve.__onlineDetectChain).toBeUndefined();

    // 恢复：下一次批量正常完成 deepseek 检测
    sb.voiceEngineDetectOnlineEngine = orig;
    const p2 = sb.voiceEngineDetectAllOnline();
    sb._callsOf('aliyun-qwen')[1].resolve(successResp({ workspaceId: 'ws_ok2' }, { credentialId: 'cq2' }, true));
    sb._callsOf('aliyun-minimax')[1].resolve(successResp({ region: 'cn' }, { credentialId: 'cm2' }, true));
    sb._callsOf('deepseek')[1].resolve(successResp({ modelId: 'ds_recovered' }, { credentialId: 'cd2' }, true));
    await p2;
    await flush(2);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'ds_recovered' });
    expect(ve.onlineDetectPending.deepseek).toBe(false);
  });
});

// ================= P2-3（N-1）在线检测失败与展示出口脱敏 =================

describe('P2-3（N-1）在线检测失败与展示出口脱敏', function () {
  const S_MSG = 'sk-N1MSG1234567890ABCDEF';
  const S_REASON = 'sk-N1REASON1234567890';
  const S_CODE = 'sk-N1CODE1234567890';

  test('单引擎在线检测失败：message 脱敏后写入 state.reason 与展示输出，普通业务文本保留', async function () {
    const sb = makeDetectSandbox();
    const ve = sb.ve;
    const p = sb.voiceEngineDetectOnlineEngine('deepseek');
    sb._callsOf('deepseek')[0].resolve({
      ok: false,
      error: { message: 'provider failed ' + S_MSG },
      reasonCode: 'provider_error',
      errorCode: 'E_PROVIDER'
    });
    await p;
    await flush(1);
    const od = ve.onlineDetect.deepseek;
    expect(od.code).toBe('detect-failed');
    expect(od.available).toBe(false);
    expect(od.reason).toContain('[REDACTED]');
    expect(od.reason).not.toContain(S_MSG);
    // 正常业务文本/原因码不被误删
    expect(od.reason).toContain('provider failed');
    expect(od.reason).toContain('provider_error');
    expect(od.reason).toContain('E_PROVIDER');
    expect(JSON.stringify(ve.onlineDetect)).not.toContain('sk-N1MSG');

    const view = sb._veOnlineStatusView(od);
    expect(view.cls).toBe('bad');
    expect(view.det).toContain('[REDACTED]');
    expect(view.det).not.toContain(S_MSG);
  });

  test('reasonCode/errorCode 含密钥形态同样脱敏；成功路径不受影响', async function () {
    const sb = makeDetectSandbox();
    const ve = sb.ve;
    const p = sb.voiceEngineDetectOnlineEngine('deepseek');
    sb._callsOf('deepseek')[0].resolve({
      ok: false,
      error: { message: 'boom ' + S_MSG },
      reasonCode: S_REASON,
      errorCode: S_CODE
    });
    await p;
    await flush(1);
    const od = ve.onlineDetect.deepseek;
    expect(od.reason).toContain('[REDACTED]');
    expect(od.reason).not.toContain(S_MSG);
    expect(od.reason).not.toContain(S_REASON);
    expect(od.reason).not.toContain(S_CODE);
    expect(JSON.stringify(ve.onlineDetect)).not.toContain('sk-N1');

    const pOk = sb.voiceEngineDetectOnlineEngine('deepseek');
    sb._callsOf('deepseek')[1].resolve(successResp({ modelId: 'n1-ok' }, { credentialId: 'cred_n1' }, true));
    await pOk;
    await flush(1);
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetect.deepseek.code).toBe('configured');
    expect(sb._veOnlineStatusView(ve.onlineDetect.deepseek).cls).toBe('ok');
  });

  test('展示出口兜底脱敏：历史/外部状态 od.reason 与 _veOnlineStatusToDetect 原始 reason 均脱敏', function () {
    const sb = makeDetectSandbox();
    const forged = { available: false, code: 'detect-failed', reason: '历史失败 sk-N1FORGED1234567890' };
    const v = sb._veOnlineStatusView(forged);
    expect(v.det).toContain('[REDACTED]');
    expect(v.det).not.toContain('sk-N1FORGED');
    const normal = sb._veOnlineStatusView({ available: false, code: 'detect-failed', reason: '网络连接超时，请重试' });
    expect(normal.det).toBe('网络连接超时，请重试');

    const mapped = sb._veOnlineStatusToDetect('deepseek', { ready: false, configured: false, reason: 'provider_unavailable sk-N1STATUS1234567890' }, false);
    expect(mapped.available).toBe(false);
    expect(mapped.reason).toContain('[REDACTED]');
    expect(mapped.reason).not.toContain('sk-N1STATUS');
    const mappedNormal = sb._veOnlineStatusToDetect('deepseek', { ready: false, configured: false, reason: 'provider_unavailable' }, false);
    expect(mappedNormal.reason).toContain('provider_unavailable');
  });
});

// ================= P2-3（N-2）_aiCredShowImpact / aiCredImpact 脱敏 =================

function makeImpactSandbox(opts) {
  opts = opts || {};
  const toasts = [];
  const credId = opts.credId || 'cred_impact_1';
  const dom = {
    aiCredMessage: { textContent: '' },
    aiCredImpact: { textContent: '' },
    aiCredBindCred: { value: credId }
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: {},
    document: { getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; } },
    toast: function (msg) { toasts.push(String(msg)); },
    _aiCredState: { capabilities: [], credentials: [{ credentialId: credId }], statusByCap: {}, pendingOperations: [] },
    _aiCredFillSelects: function () {},
    _aiCredRender: function () {}
  };
  sb.api = opts.api || {};
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  code += '\n' + extractFn('_rokitRedactSecretText');
  code += '\n' + extractFn('_aiCredReason');
  code += '\n' + extractFn('_aiCredSetMessage');
  code += '\n' + extractFn('_aiCredFindCred');
  code += '\n' + extractFn('_aiCredSelectedCred');
  code += '\n' + extractFn('_aiCredShowImpact');
  code += '\n' + extractWindowFn('aiCredImpact');
  vm.runInContext(code, sb);
  return { sb: sb, dom: dom, toasts: toasts };
}

describe('P2-3（N-2）影响读取错误文本脱敏', function () {
  const SECRET = 'sk-N2IMPACT1234567890ABCDEF';

  test('_aiCredShowImpact 失败原因脱敏、普通原因保留、成功影响正常展示', function () {
    const h = makeImpactSandbox();
    h.sb._aiCredShowImpact({ ok: false, reasonCode: 'impact_failed ' + SECRET });
    expect(h.dom.aiCredImpact.textContent).toContain('影响读取失败');
    expect(h.dom.aiCredImpact.textContent).toContain('[REDACTED]');
    expect(h.dom.aiCredImpact.textContent).not.toContain(SECRET);

    const h2 = makeImpactSandbox({ credId: 'cred_ok_2' });
    h2.sb._aiCredShowImpact({ ok: false, reasonCode: 'impact_denied' });
    expect(h2.dom.aiCredImpact.textContent).toBe('影响读取失败：impact_denied');

    const h3 = makeImpactSandbox({ credId: 'cred_ok_3' });
    h3.sb._aiCredShowImpact({ ok: true, credentialId: 'cred_ok_3', status: 'active', count: 2, validLeaseCount: 1, consumers: [{ consumerId: 'c1' }] });
    expect(h3.dom.aiCredImpact.textContent).toContain('凭据：cred_ok_3');
    expect(h3.dom.aiCredImpact.textContent).toContain('受影响消费者数：2');
    expect(h3.dom.aiCredImpact.textContent).toContain('有效租约数：1');
  });

  test('window.aiCredImpact catch 异常文案脱敏且不绕过脱敏写 #aiCredImpact', async function () {
    const h = makeImpactSandbox({
      api: {
        aiCredentialImpact: function () { return Promise.reject(new Error('impact boom ' + SECRET)); }
      }
    });
    await h.sb.window.aiCredImpact();
    await flush(1);
    const msg = h.dom.aiCredMessage.textContent;
    expect(msg).toContain('影响读取失败');
    expect(msg).toContain('[REDACTED]');
    expect(msg).not.toContain(SECRET);
    expect(h.dom.aiCredImpact.textContent).toBe('');
    expect(h.toasts.join('\n')).not.toContain(SECRET);
    expect(h.toasts.join('\n')).toContain('[REDACTED]');
  });
});

// ================= P2-3（N-3）凭据部分成功语义与防重复创建 =================

describe('P2-3（N-3）凭据部分成功语义与防重复创建', function () {
  const SECRET = 'sk-N3SECRET1234567890ABCDEF';

  function n3Dom(spec, key) {
    const dom = {};
    dom[spec.accountId] = { value: 'payg' };
    dom[spec.apiKeyId] = { value: key === undefined ? SECRET : key };
    dom[spec.btnId] = { disabled: false };
    return dom;
  }
  function n3SavePayloadArg(a, b) { return b !== undefined ? b : a; }

  for (const spec of iaProviderSpecs()) {
    test(spec.name + '：凭据创建失败 → 不保存配置、不记录已创建引用、按钮与输入恢复', async function () {
      const dom = n3Dom(spec);
      const createPayloads = [];
      let saveCalls = 0;
      const api = {
        aiCredentialSecretInput: function (payload) {
          createPayloads.push(clone(payload));
          return Promise.resolve({ ok: false, reasonCode: 'credential_create_denied' });
        }
      };
      api[spec.saveApi] = function () { saveCalls++; return Promise.resolve({ ok: true }); };
      const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
      await spec.call(h.sb);
      await flush(3);
      expect(createPayloads.length, spec.name).toBe(1);
      expect(createPayloads[0].newSecret, spec.name).toBe(SECRET);
      expect(saveCalls, spec.name).toBe(0);
      expect(dom[spec.apiKeyId].value, spec.name).toBe('');
      expect(dom[spec.btnId].disabled, spec.name).toBe(false);
      const refs = h.state.voiceEngine.online.pendingCredentialRefs || {};
      expect(refs[spec.pid], spec.name + ' no created ref').toBeUndefined();
      const tt = JSON.stringify(h.toasts);
      expect(tt, spec.name).toContain('在线语音凭据保存失败');
      expect(tt, spec.name).not.toContain('凭据已保存，但在线语音配置保存失败');
      expect(tt, spec.name).not.toContain(SECRET);
      expect(JSON.stringify(h.state), spec.name).not.toContain(SECRET);
      expect(h.spies.localStorageWrites, spec.name).toBe(0);
      expect(h.spies.sessionStorageWrites, spec.name).toBe(0);
    });

    test(spec.name + '：绑定镜像失败按部分成功处理（保留非敏感引用、失效旧检测、不重复 create）', async function () {
      const variants = [
        { redacted: true, resp: { ok: false, credentialId: 'cred_mirror_1', bindingCommitted: true, reasonCode: 'credential_ref_mirror_failed', errorCode: 'credential_ref_mirror_failed', mirrorReason: 'hook_exception sk-N3MIRROR1234567890' } },
        { redacted: false, resp: { ok: false, credentialId: 'cred_mirror_2', bindingCommitted: true, reasonCode: 'credential_ref_mirror_failed' } }
      ];
      for (const variant of variants) {
        const dom = n3Dom(spec);
        const createPayloads = [];
        const savePayloads = [];
        const api = {
          aiCredentialSecretInput: function (payload) {
            createPayloads.push(clone(payload));
            return Promise.resolve(clone(variant.resp));
          }
        };
        api[spec.saveApi] = function (a, b) { savePayloads.push(clone(n3SavePayloadArg(a, b))); return Promise.resolve({ ok: true }); };
        const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
        const reqBefore = h.state.voiceEngine.onlineDetectReq[spec.pid] || 0;
        await spec.call(h.sb);
        await flush(3);
        expect(createPayloads.length, spec.name).toBe(1);
        expect(savePayloads.length, spec.name + ' mirror no config save').toBe(0);
        expect(dom[spec.apiKeyId].value, spec.name).toBe('');
        expect(dom[spec.btnId].disabled, spec.name).toBe(false);
        const tt = JSON.stringify(h.toasts);
        expect(tt, spec.name).toContain('凭据已保存，但凭据绑定镜像更新失败');
        expect(tt, spec.name).toContain('不会重复创建凭据');
        if (variant.redacted) {
          expect(tt, spec.name + ' mirror reason redacted').toContain('[REDACTED]');
        } else {
          expect(tt, spec.name + ' mirror reason fallback').toContain('credential_ref_mirror_failed');
        }
        expect(tt, spec.name).not.toContain(SECRET);
        expect(tt, spec.name).not.toContain('sk-N3MIRROR');
        const refs = h.state.voiceEngine.online.pendingCredentialRefs || {};
        expect(refs[spec.pid], spec.name + ' created ref').toMatchObject({
          credentialId: variant.resp.credentialId,
          capabilityId: spec.engine().pilotCapabilityId,
          mirrorFailed: true
        });
        expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' mirror stale').toMatchObject({ stale: true, available: false });
        expect(h.state.voiceEngine.onlineDetectReq[spec.pid] || 0, spec.name + ' mirror req').toBeGreaterThan(reqBefore);
        expect(h.spies.engineDetect, spec.name + ' mirror detect').toContain(spec.pid);
        expect(h.spies.governanceRefresh, spec.name + ' mirror gov').toContain(spec.pid);
        expect(h.spies.aiCredRefresh, spec.name + ' mirror cred').toBeGreaterThanOrEqual(1);
        expect(JSON.stringify(h.state), spec.name).not.toContain(SECRET);

        // 重试配置保存（不带新密钥）：复用已创建引用，不重复 create，成功后清理引用
        await spec.call(h.sb);
        await flush(3);
        expect(createPayloads.length, spec.name + ' mirror retry no create').toBe(1);
        expect(savePayloads.length, spec.name + ' mirror retry saved').toBe(1);
        expect(savePayloads[0].apiKey, spec.name + ' mirror retry no apiKey').toBeUndefined();
        const refsAfter = h.state.voiceEngine.online.pendingCredentialRefs || {};
        expect(refsAfter[spec.pid], spec.name + ' mirror retry cleared').toBeUndefined();
        expect(JSON.stringify(h.toasts), spec.name + ' mirror retry secret').not.toContain(SECRET);
      }
    });

    test(spec.name + '：凭据创建成功后配置保存失败 → 精确部分成功提示、旧检测失效、重试（含带新密钥）均不重复 create', async function () {
      for (const mode of ['sync-throw', 'resolve-fail', 'reject']) {
        const dom = n3Dom(spec);
        const createPayloads = [];
        const savePayloads = [];
        let saveMode = mode;
        const api = {
          aiCredentialSecretInput: function (payload) {
            createPayloads.push(clone(payload));
            return Promise.resolve({ ok: true, credentialId: 'cred_n3_ok' });
          }
        };
        api[spec.saveApi] = function (a, b) {
          savePayloads.push(clone(n3SavePayloadArg(a, b)));
          const cur = saveMode;
          if (cur === 'sync-throw') { saveMode = 'ok'; throw new Error('save sync ' + SECRET); }
          if (cur === 'resolve-fail') { saveMode = 'ok'; return Promise.resolve({ ok: false, error: { message: 'invalid config ' + SECRET } }); }
          if (cur === 'reject') { saveMode = 'ok'; return Promise.reject(new Error('save reject ' + SECRET)); }
          return Promise.resolve({ ok: true });
        };
        const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
        const reqBefore = h.state.voiceEngine.onlineDetectReq[spec.pid] || 0;
        await spec.call(h.sb);
        await flush(3);
        expect(createPayloads.length, spec.name + ' ' + mode + ' create').toBe(1);
        expect(createPayloads[0].newSecret, spec.name + ' ' + mode + ' create secret').toBe(SECRET);
        expect(savePayloads.length, spec.name + ' ' + mode + ' save').toBe(1);
        expect(savePayloads[0].apiKey, spec.name + ' ' + mode + ' no apiKey').toBeUndefined();
        expect(dom[spec.apiKeyId].value, spec.name + ' ' + mode + ' input').toBe('');
        expect(dom[spec.btnId].disabled, spec.name + ' ' + mode + ' btn').toBe(false);
        const tt = JSON.stringify(h.toasts);
        expect(tt, spec.name + ' ' + mode).toContain('凭据已保存，但在线语音配置保存失败。可以重试配置保存，不需要重新创建凭据。');
        expect(tt, spec.name + ' ' + mode).toContain('[REDACTED]');
        expect(tt, spec.name + ' ' + mode).not.toContain(SECRET);
        expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' ' + mode + ' stale').toMatchObject({ stale: true, available: false });
        expect(h.state.voiceEngine.onlineDetectReq[spec.pid] || 0, spec.name + ' ' + mode + ' req').toBeGreaterThan(reqBefore);
        const refs = h.state.voiceEngine.online.pendingCredentialRefs || {};
        expect(refs[spec.pid], spec.name + ' ' + mode + ' ref').toMatchObject({
          credentialId: 'cred_n3_ok',
          capabilityId: spec.engine().pilotCapabilityId,
          mirrorFailed: false
        });
        expect(JSON.stringify(refs)).not.toContain(SECRET);
        expect(JSON.stringify(h.state)).not.toContain(SECRET);

        // N-3 修复：带新密钥重试时不得静默沿用旧引用，也不得重复 create；必须显式决策。
        dom[spec.apiKeyId].value = 'sk-N3NEWKEY1234567890ABCDEF';
        saveMode = 'resolve-fail';
        await spec.call(h.sb);
        await flush(3);
        expect(createPayloads.length, spec.name + ' ' + mode + ' newkey no create').toBe(1);
        expect(savePayloads.length, spec.name + ' ' + mode + ' newkey no silent save').toBe(1);
        expect(dom[spec.apiKeyId].value, spec.name + ' ' + mode + ' newkey input cleared').toBe('');
        const tt2 = JSON.stringify(h.toasts);
        expect(tt2, spec.name + ' ' + mode + ' newkey decision hint').toContain('不会静默复用旧凭据或重复创建');
        expect(tt2, spec.name + ' ' + mode + ' newkey decision choices').toContain('继续使用现有凭据');
        expect(tt2, spec.name + ' ' + mode + ' newkey decision replace').toContain('用新密钥替换');
        expect(tt2, spec.name + ' ' + mode + ' newkey decision terminate').toContain('终止该操作');
        expect(tt2, spec.name + ' ' + mode + ' newkey secret').not.toContain('sk-N3NEWKEY');
        const refsMid = h.state.voiceEngine.online.pendingCredentialRefs || {};
        expect(refsMid[spec.pid], spec.name + ' ' + mode + ' newkey ref kept').toMatchObject({ credentialId: 'cred_n3_ok' });

        // 最终不带密钥重试成功：不重复 create、保存成功清理引用
        const reqBeforeRetry = h.state.voiceEngine.onlineDetectReq[spec.pid] || 0;
        saveMode = 'ok';
        await spec.call(h.sb);
        await flush(3);
        expect(createPayloads.length, spec.name + ' ' + mode + ' final no create').toBe(1);
        expect(savePayloads.length, spec.name + ' ' + mode + ' final save').toBe(2);
        expect(savePayloads[1].apiKey, spec.name + ' ' + mode + ' final no apiKey').toBeUndefined();
        expect((h.state.voiceEngine.online.pendingCredentialRefs || {})[spec.pid], spec.name + ' ' + mode + ' final cleared').toBeUndefined();
        expect((h.state.voiceEngine.onlineDetectReq[spec.pid] || 0), spec.name + ' ' + mode + ' final req').toBeGreaterThan(reqBeforeRetry);
        expect(JSON.stringify(h.state), spec.name + ' ' + mode + ' final secret').not.toContain(SECRET);
        expect(JSON.stringify(h.state), spec.name + ' ' + mode + ' final newkey').not.toContain('sk-N3NEWKEY');
      }
    });

    test(spec.name + '：全成功路径清理已创建引用并刷新检测/治理，无明文残留', async function () {
      const dom = n3Dom(spec);
      const createPayloads = [];
      const savePayloads = [];
      const api = {
        aiCredentialSecretInput: function (payload) { createPayloads.push(clone(payload)); return Promise.resolve({ ok: true, credentialId: 'cred_all_ok' }); }
      };
      api[spec.saveApi] = function (a, b) { savePayloads.push(clone(n3SavePayloadArg(a, b))); return Promise.resolve({ ok: true }); };
      const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
      await spec.call(h.sb);
      await flush(3);
      expect(createPayloads.length, spec.name).toBe(1);
      expect(savePayloads.length, spec.name).toBe(1);
      expect(savePayloads[0].apiKey, spec.name).toBeUndefined();
      expect(dom[spec.apiKeyId].value, spec.name).toBe('');
      expect(dom[spec.btnId].disabled, spec.name).toBe(false);
      expect((h.state.voiceEngine.online.pendingCredentialRefs || {})[spec.pid], spec.name + ' ref cleared').toBeUndefined();
      expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' stale').toMatchObject({ stale: true, available: false });
      expect(h.spies.governanceRefresh).toContain(spec.pid);
      expect(h.spies.engineDetect).toContain(spec.pid);
      expect(h.spies.aiCredRefresh).toBeGreaterThanOrEqual(1);
      const tt = JSON.stringify(h.toasts);
      expect(tt).not.toContain(SECRET);
      expect(JSON.stringify(h.state)).not.toContain(SECRET);
      expect(h.spies.localStorageWrites).toBe(0);
      expect(h.spies.sessionStorageWrites).toBe(0);
    });

    test(spec.name + '：已有凭据引用与当前能力不匹配时不重复 create、不保存配置、不误清引用', async function () {
      for (const withKey of [true, false]) {
        const dom = n3Dom(spec, withKey ? undefined : '');
        let createCalls = 0, saveCalls = 0;
        const api = {
          aiCredentialSecretInput: function () { createCalls++; return Promise.resolve({ ok: true, credentialId: 'cred_should_not_create' }); }
        };
        api[spec.saveApi] = function () { saveCalls++; return Promise.resolve({ ok: true }); };
        const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn] });
        const seeded = { credentialId: 'cred_other_cap', capabilityId: 'tts:other-capability', mirrorFailed: false, createdAt: 123 };
        h.state.voiceEngine.online.pendingCredentialRefs = {};
        h.state.voiceEngine.online.pendingCredentialRefs[spec.pid] = seeded;
        await spec.call(h.sb);
        await flush(3);
        expect(dom[spec.apiKeyId].value, spec.name + ' ' + withKey).toBe('');
        expect(dom[spec.btnId].disabled, spec.name + ' ' + withKey).toBe(false);
        expect(createCalls, spec.name + ' ' + withKey + ' no create').toBe(0);
        expect(saveCalls, spec.name + ' ' + withKey + ' no save').toBe(0);
        const tt = JSON.stringify(h.toasts);
        if (withKey) {
          expect(tt, spec.name + ' ' + withKey).toContain('新的 API Key');
          expect(tt, spec.name + ' ' + withKey).toContain('不会静默复用旧凭据或重复创建');
          expect(tt, spec.name + ' ' + withKey).toContain('继续使用现有凭据');
        } else {
          expect(tt, spec.name + ' ' + withKey).toContain('与当前配置不匹配');
          expect(tt, spec.name + ' ' + withKey).toContain('capability');
          expect(tt, spec.name + ' ' + withKey).toContain('不会静默沿用旧引用或重复创建');
        }
        expect(tt, spec.name + ' ' + withKey).not.toContain(SECRET);
        expect(h.state.voiceEngine.online.pendingCredentialRefs[spec.pid], spec.name + ' ' + withKey + ' ref preserved').toMatchObject(seeded);
      }
    });
  }

  test('部分成功/镜像失败路径：刷新与检测函数同步抛出或 Promise 拒绝时被隔离，按钮恢复且不误清引用', async function () {
    for (const spec of iaProviderSpecs()) {
      for (const mode of ['throw', 'reject']) {
        for (const createResp of [
          { ok: true, credentialId: 'cred_iso_ok' },
          { ok: false, credentialId: 'cred_iso_mirror', bindingCommitted: true, reasonCode: 'credential_ref_mirror_failed' }
        ]) {
          const dom = n3Dom(spec);
          const api = {
            aiCredentialSecretInput: function () { return Promise.resolve(clone(createResp)); }
          };
          api[spec.saveApi] = function () { return Promise.resolve({ ok: true }); };
          const extraGlobals = {
            aiCredRefresh: function () { if (mode === 'throw') throw new Error('refresh sync'); return Promise.reject(new Error('refresh reject')); },
            _veVoiceGovernanceRefresh: function () { if (mode === 'throw') throw new Error('gov sync'); return Promise.reject(new Error('gov reject')); },
            voiceEngineDetectOnlineEngine: function () { if (mode === 'throw') throw new Error('detect sync'); return Promise.reject(new Error('detect reject')); }
          };
          const h = makeSaveSandbox({ engines: [spec.engine()], dom: dom, api: api, winFns: [spec.saveFn], extraGlobals: extraGlobals });
          await spec.call(h.sb);
          await flush(4);
          expect(dom[spec.btnId].disabled, spec.name + ' ' + mode).toBe(false);
          expect(dom[spec.apiKeyId].value, spec.name + ' ' + mode).toBe('');
          const tt = JSON.stringify(h.toasts);
          expect(tt, spec.name + ' ' + mode).not.toContain(SECRET);
          expect(tt, spec.name + ' ' + mode).toContain('已保存');
          expect(h.state.voiceEngine.onlineDetect[spec.pid], spec.name + ' ' + mode + ' stale').toMatchObject({ stale: true, available: false });
          if (createResp.ok === true) {
            expect((h.state.voiceEngine.online.pendingCredentialRefs || {})[spec.pid], spec.name + ' ' + mode + ' cleared').toBeUndefined();
          } else {
            expect((h.state.voiceEngine.online.pendingCredentialRefs || {})[spec.pid], spec.name + ' ' + mode + ' mirror ref kept').toMatchObject({ credentialId: 'cred_iso_mirror' });
          }
          expect(JSON.stringify(h.state)).not.toContain(SECRET);
        }
      }
    }
  });
});

// ================= P2-3（N-4）本地检测并发复用与整链完成语义 =================

function makeLocalDetectSandbox() {
  const engines = [
    { id: 'xtts-v2', label: 'XTTS v2', kind: 'LOCAL_MODEL', implemented: true, defaults: { baseUrl: 'http://127.0.0.1:8020' } },
    { id: 'aliyun-qwen', providerId: 'aliyun-qwen', label: 'Qwen', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] },
    { id: 'aliyun-minimax', providerId: 'aliyun-minimax', label: 'MiniMax', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'subscription'] },
    { id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] }
  ];
  const localCalls = [];
  const onlineCalls = { 'aliyun-qwen': [], 'aliyun-minimax': [], deepseek: [] };
  const toasts = [];
  const state = {
    step: 13,
    voiceEngine: {
      kind: 'LOCAL_MODEL', engineId: 'xtts-v2', enginesCache: engines,
      local: { baseUrl: 'http://127.0.0.1:8020', perEngine: {} },
      online: { providerId: '', apiKeyPresent: false, providerAccountTypes: {} },
      localDetect: {}, localDetectedAt: 0,
      localDetecting: false, autoDetecting: false,
      onlineDetect: {}, onlineDetectPending: {}, onlineDetectReq: {},
      onlineDetecting: false, onlineRedetectPending: false, onlineDetectedAt: 0,
      initialDetecting: false, modeDetect: null,
      perEngineState: {}, reachable: false, tested: false
    }
  };
  const sb = {
    console: console, String: String, Number: Number, Array: Array, Object: Object, JSON: JSON,
    Math: Math, Date: Date, RegExp: RegExp, Error: Error, Promise: Promise, Boolean: Boolean,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    state: state,
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return id === 'ctrlBox' ? { innerHTML: '' } : null; }
    },
    esc: function (s) { return String(s == null ? '' : s); },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    renderVoiceEngineStep: function () { sb._renderCalls++; },
    _renderCalls: 0, _localCalls: localCalls, _onlineCalls: onlineCalls, _toasts: toasts
  };
  sb.api = {
    voiceEngineDetectLocalAll: function (payload) {
      const d = deferred();
      localCalls.push({ payload: payload, d: d });
      return d.promise;
    },
    voiceOnlineQwenConfig: function () { const d = deferred(); onlineCalls['aliyun-qwen'].push(d); return d.promise; },
    voiceOnlineQwenStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineMinimaxConfig: function () { const d = deferred(); onlineCalls['aliyun-minimax'].push(d); return d.promise; },
    voiceOnlineMinimaxStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineProviderConfig: function (id) { const d = deferred(); (onlineCalls[id] = onlineCalls[id] || []).push(d); return d.promise; },
    voiceOnlineProviderStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); }
  };
  sb.window = sb; sb.self = sb; sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of DETECT_FNS) code += '\n' + extractFn(n);
  for (const n of DETECT_WIN_FNS) code += '\n' + extractWindowFn(n);
  code += '\n' + extractWindowFn('voiceEngineDetectAllLocal');
  vm.runInContext(code, sb);
  sb.ve = state.voiceEngine;
  return sb;
}

describe('P2-3（N-4）本地检测并发复用与整链完成语义', function () {
  test('本地检测进行中重复调用：返回同一真实 Promise、不重复启动、完成前不提前结算', async function () {
    const sb = makeLocalDetectSandbox();
    const ve = sb.ve;
    const p1 = sb.window.voiceEngineDetectAllLocal();
    expect(sb._localCalls.length).toBe(1);
    expect(ve.localDetecting).toBe(true);
    let settled = false;
    p1.then(function () { settled = true; }, function () { settled = true; });
    const p2 = sb.window.voiceEngineDetectAllLocal();
    expect(p2).toBe(p1);
    expect(sb._localCalls.length).toBe(1);
    await flush(2);
    expect(settled).toBe(false);
    sb._localCalls[0].d.resolve({
      ok: true,
      results: [{ engineId: 'xtts-v2', ready: true, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded' }]
    });
    await p1;
    await flush(2);
    expect(settled).toBe(true);
    expect(ve.localDetecting).toBe(false);
    expect(ve.autoDetecting).toBe(false);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve.__localDetectPromise).toBeUndefined();
  });

  test('外部仅置 localDetecting 标志而无 Promise：轮询等待标志结束，不返回 null 冒充完成也不重复启动', async function () {
    const sb = makeLocalDetectSandbox();
    const ve = sb.ve;
    ve.localDetecting = true;
    let settled = false;
    const p = sb.window.voiceEngineDetectAllLocal();
    p.then(function () { settled = true; }, function () { settled = true; });
    expect(sb._localCalls.length).toBe(0);
    await flush(2);
    expect(settled).toBe(false);
    ve.localDetect = { 'xtts-v2': { ready: true } };
    ve.localDetecting = false;
    await p;
    expect(settled).toBe(true);
    expect(sb._localCalls.length).toBe(0);
  });

  test('initialDetecting 等待真实本地检测与在线批次链全部完成，重复调用返回同一 Promise', async function () {
    const sb = makeLocalDetectSandbox();
    const ve = sb.ve;
    let initSettled = false;
    const pInit = sb.window.voiceEngineStartAvailabilityDetection();
    pInit.then(function () { initSettled = true; }, function () { initSettled = true; });
    expect(ve.initialDetecting).toBe(true);
    expect(sb._localCalls.length).toBe(1);
    expect(sb._onlineCalls['aliyun-qwen'].length).toBe(1);
    expect(sb._onlineCalls['aliyun-minimax'].length).toBe(1);
    expect(sb._onlineCalls.deepseek.length).toBe(1);
    expect(sb.window.voiceEngineStartAvailabilityDetection()).toBe(pInit);

    // 本地先完成，在线链仍 pending：不得提前结束 initialDetecting
    sb._localCalls[0].d.resolve({
      ok: true,
      results: [{ engineId: 'xtts-v2', ready: true, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded' }]
    });
    await flush(2);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve.initialDetecting).toBe(true);
    expect(initSettled).toBe(false);

    sb._onlineCalls['aliyun-qwen'][0].resolve(successResp({ workspaceId: 'ws_n4' }, { credentialId: 'cq' }, true));
    sb._onlineCalls['aliyun-minimax'][0].resolve(successResp({ region: 'cn' }, { credentialId: 'cm' }, true));
    sb._onlineCalls.deepseek[0].resolve(successResp({ modelId: 'ds_n4' }, { credentialId: 'cd' }, true));
    await pInit;
    await flush(2);
    expect(initSettled).toBe(true);
    expect(ve.initialDetecting).toBe(false);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineDetect.deepseek).toMatchObject({ available: true, code: 'configured' });
  });

  test('本地检测失败正常收尾并可重新检测；旧批次晚到不清理新批次状态', async function () {
    const sb = makeLocalDetectSandbox();
    const ve = sb.ve;
    const pFail = sb.window.voiceEngineDetectAllLocal();
    sb._localCalls[0].d.reject(new Error('local detect boom'));
    await pFail;
    await flush(2);
    expect(ve.localDetecting).toBe(false);
    expect(ve.autoDetecting).toBe(false);
    expect(ve.__localDetectPromise).toBeUndefined();
    expect(ve.localDetectedAt).toBeGreaterThan(0);

    const pRecover = sb.window.voiceEngineDetectAllLocal();
    expect(sb._localCalls.length).toBe(2);
    sb._localCalls[1].d.resolve({
      ok: true,
      results: [{ engineId: 'xtts-v2', ready: true, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded' }]
    });
    await pRecover;
    await flush(2);
    expect(ve.localDetect['xtts-v2']).toMatchObject({ ready: true });

    // 模拟外部强制重置旧链后启动新批次：旧批次晚到不得清理/写新批次状态
    const sb2 = makeLocalDetectSandbox();
    const ve2 = sb2.ve;
    const pOld = sb2.window.voiceEngineDetectAllLocal();
    expect(sb2._localCalls.length).toBe(1);
    delete ve2.__localDetectPromise;
    ve2.localDetecting = false;
    ve2.autoDetecting = false;
    const pNew = sb2.window.voiceEngineDetectAllLocal();
    expect(sb2._localCalls.length).toBe(2);
    expect(ve2.localDetecting).toBe(true);
    sb2._localCalls[0].d.resolve({
      ok: true,
      results: [{ engineId: 'xtts-v2', ready: false, connectionStatus: 'refused', responseStatus: 'no_response' }]
    });
    await pOld;
    await flush(1);
    expect(ve2.localDetecting).toBe(true);
    expect(ve2.__localDetectPromise).toBe(pNew);
    expect(ve2.localDetect['xtts-v2']).toBeUndefined();
    sb2._localCalls[1].d.resolve({
      ok: true,
      results: [{ engineId: 'xtts-v2', ready: true, connectionStatus: 'connected', responseStatus: 'ok', modelStatus: 'loaded' }]
    });
    await pNew;
    await flush(2);
    expect(ve2.localDetecting).toBe(false);
    expect(ve2.localDetect['xtts-v2']).toMatchObject({ ready: true });
    expect(ve2.__localDetectPromise).toBeUndefined();
  });
});

// ================= P2-3（N-5）Managed 同步抛错精确回滚 =================

describe('P2-3（N-5）Managed Create/Rotate 同步抛错按身份回滚', function () {
  const SECRET = 'sk-N5MANAGED1234567890ABCDEF';

  test('Create 同步抛错：回滚本次 pending、输入清空、Toast 脱敏、payload.newSecret 已删除', async function () {
    const dom = { veGovNewSecret_deepseek: { value: SECRET } };
    const h = makeManagedSandbox({ dom: dom });
    let rawPayload = null, seenSecret = '';
    h.sb.api.aiCredentialSecretInput = function (payload) {
      rawPayload = payload;
      seenSecret = payload.newSecret;
      throw new Error('sync create throw ' + SECRET);
    };
    await h.sb.window.voiceOnlineCreateManaged('deepseek');
    await flush(2);
    expect(dom.veGovNewSecret_deepseek.value).toBe('');
    expect(seenSecret).toBe(SECRET);
    expect(rawPayload.newSecret).toBeUndefined();
    expect(h.sb._veVoiceGovPending.deepseek).toBeUndefined();
    expect(h.renderPendingCalls).toContain('deepseek');
    const tt = JSON.stringify(h.toasts);
    expect(tt).toContain('新建 Managed 凭据异常');
    expect(tt).toContain('[REDACTED]');
    expect(tt).not.toContain(SECRET);
    expect(JSON.stringify(h.sb.state)).not.toContain(SECRET);
    expect(JSON.stringify(h.sb._veVoiceGovPending)).not.toContain(SECRET);
  });

  test('Rotate 同步抛错：回滚本次 rotate pending、输入清空、Toast 脱敏、payload.newSecret 已删除', async function () {
    const dom = { veGovRotateSecret_deepseek: { value: SECRET } };
    const h = makeManagedSandbox({ dom: dom, winFns: ['voiceOnlineRotateManaged'] });
    h.sb._veVoiceGovStatus.deepseek = { credentialRef: { credentialId: 'cred_n5_1' } };
    let rawPayload = null, seenSecret = '';
    h.sb.api.aiCredentialSecretInput = function (payload) {
      rawPayload = payload;
      seenSecret = payload.newSecret;
      throw new Error('sync rotate throw ' + SECRET);
    };
    await h.sb.window.voiceOnlineRotateManaged('deepseek');
    await flush(2);
    expect(dom.veGovRotateSecret_deepseek.value).toBe('');
    expect(seenSecret).toBe(SECRET);
    expect(rawPayload.newSecret).toBeUndefined();
    expect(h.sb._veVoiceGovPending.deepseek).toBeUndefined();
    expect(h.renderPendingCalls).toContain('deepseek');
    const tt = JSON.stringify(h.toasts);
    expect(tt).toContain('轮换异常');
    expect(tt).toContain('[REDACTED]');
    expect(tt).not.toContain(SECRET);
    expect(JSON.stringify(h.sb.state)).not.toContain(SECRET);
    expect(JSON.stringify(h.sb._veVoiceGovPending)).not.toContain(SECRET);
  });

  test('同步抛错期间已写入更新并发 operation：不得误删', async function () {
    const newerCreate = { action: 'update', opId: 'op_newer_create_1', credentialId: 'cred_newer_1' };
    const domC = { veGovNewSecret_deepseek: { value: SECRET } };
    const hC = makeManagedSandbox({ dom: domC });
    hC.sb.api.aiCredentialSecretInput = function () {
      hC.sb._veVoiceGovPending.deepseek = newerCreate;
      throw new Error('sync create throw ' + SECRET);
    };
    await hC.sb.window.voiceOnlineCreateManaged('deepseek');
    await flush(2);
    expect(hC.sb._veVoiceGovPending.deepseek).toEqual(newerCreate);
    expect(domC.veGovNewSecret_deepseek.value).toBe('');
    expect(JSON.stringify(hC.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hC.toasts)).not.toContain(SECRET);

    const newerRotate = { action: 'rotate', opId: 'op_newer_rotate_1', credentialId: 'cred_newer_2' };
    const domR = { veGovRotateSecret_deepseek: { value: SECRET } };
    const hR = makeManagedSandbox({ dom: domR, winFns: ['voiceOnlineRotateManaged'] });
    hR.sb._veVoiceGovStatus.deepseek = { credentialRef: { credentialId: 'cred_n5_2' } };
    hR.sb.api.aiCredentialSecretInput = function () {
      hR.sb._veVoiceGovPending.deepseek = newerRotate;
      throw new Error('sync rotate throw ' + SECRET);
    };
    await hR.sb.window.voiceOnlineRotateManaged('deepseek');
    await flush(2);
    expect(hR.sb._veVoiceGovPending.deepseek).toEqual(newerRotate);
    expect(domR.veGovRotateSecret_deepseek.value).toBe('');
    expect(JSON.stringify(hR.toasts)).toContain('[REDACTED]');
    expect(JSON.stringify(hR.toasts)).not.toContain(SECRET);
  });

  test('调用前已存在真实 pending：同步抛错只回滚本次预置并恢复原 pending，不误删真实已提交操作', async function () {
    const realCreate = { stage: 'create_submitted', opId: 'op_real_create', capabilityId: 'tts:deepseek', message: '真实已提交新建操作' };
    const domC = { veGovNewSecret_deepseek: { value: SECRET } };
    const hC = makeManagedSandbox({ dom: domC });
    hC.sb._veVoiceGovPending.deepseek = realCreate;
    hC.sb.api.aiCredentialSecretInput = function () {
      expect(hC.sb._veVoiceGovPending.deepseek.opId).toBe('op_real_create');
      throw new Error('sync create throw');
    };
    await hC.sb.window.voiceOnlineCreateManaged('deepseek');
    await flush(2);
    expect(hC.sb._veVoiceGovPending.deepseek).toBe(realCreate);
    expect(domC.veGovNewSecret_deepseek.value).toBe('');
    expect(hC.renderPendingCalls).toContain('deepseek');

    const realRotate = { action: 'rotate', opId: 'op_real_rotate', credentialId: 'cred_n5_3', message: '真实已提交轮换操作' };
    const domR = { veGovRotateSecret_deepseek: { value: SECRET } };
    const hR = makeManagedSandbox({ dom: domR, winFns: ['voiceOnlineRotateManaged'] });
    hR.sb._veVoiceGovStatus.deepseek = { credentialRef: { credentialId: 'cred_n5_3' } };
    hR.sb._veVoiceGovPending.deepseek = realRotate;
    hR.sb.api.aiCredentialSecretInput = function () {
      throw new Error('sync rotate throw');
    };
    await hR.sb.window.voiceOnlineRotateManaged('deepseek');
    await flush(2);
    expect(hR.sb._veVoiceGovPending.deepseek).toBe(realRotate);
    expect(domR.veGovRotateSecret_deepseek.value).toBe('');
    expect(hR.renderPendingCalls).toContain('deepseek');
  });

  test('非同步抛错（异步失败响应）仍保留已提交 pending，不被回滚逻辑误清', async function () {
    const domC = { veGovNewSecret_deepseek: { value: SECRET } };
    const hC = makeManagedSandbox({ dom: domC });
    const pC = hC.sb.window.voiceOnlineCreateManaged('deepseek');
    await flush(1);
    hC.secretInput.resolve({ ok: false, reasonCode: 'create_failed' });
    await pC;
    await flush(2);
    expect(hC.sb._veVoiceGovPending.deepseek).toMatchObject({ stage: 'create_submitted', opId: 'op_test_1' });

    const domR = { veGovRotateSecret_deepseek: { value: SECRET } };
    const hR = makeManagedSandbox({ dom: domR, winFns: ['voiceOnlineRotateManaged'] });
    hR.sb._veVoiceGovStatus.deepseek = { credentialRef: { credentialId: 'cred_n5_4' } };
    const pR = hR.sb.window.voiceOnlineRotateManaged('deepseek');
    await flush(1);
    hR.secretInput.resolve({ ok: false, reasonCode: 'rotate_failed' });
    await pR;
    await flush(2);
    expect(hR.sb._veVoiceGovPending.deepseek).toMatchObject({ action: 'rotate', opId: 'op_test_1', credentialId: 'cred_n5_4' });
  });
});

