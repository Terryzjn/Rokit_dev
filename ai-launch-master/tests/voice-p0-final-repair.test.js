// P0 在线语音最终补修专项测试（ROKIT-UNIVERSAL-ONLINE-VOICE-P0-FINAL-REPAIR-001）
//
// 覆盖 P0-A（账户类型完全动态化）与 P0-B（检测响应过期写入竞态）：
// - 在线面板账户类型公共逻辑对 ['payg','subscription'] / ['free'] / ['enterprise'] /
//   ['payg','enterprise'] / ['unknown','free'] / [] / ['unknown'] 及未知合法类型的矩阵
// - AI 凭据设置页三入口（scope / adopt / create）动态选项、能力切换旧值处理与一致校验
// - 后端 Policy 未弱化（仍按 capability allowedAccountTypes 失败关闭）
// - 真实异步时序：旧响应不得写 providerConfigs / providerBindings / 专用 config/binding /
//   onlineDetect / pending / apiKeyPresent，不得触发 UI；新失败时旧成功不得写回；
//   单引擎与批量交错、保存触发重检、凭据刷新重检、连续多请求仅最新提交。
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

const VE_HELPER_FNS = [
  '_veAvailabilityView', '_veOnlineStatusView', '_veOnlineStatusToDetect', '_veModeDetectInfo',
  '_veOpFieldId', '_veOpEngine', '_veOpReadControl', '_veOpErrorText',
  '_veAllowedAccountTypes', '_veRequiresAccountType', '_veAccountTypeLabel',
  '_veAccountTypeSelection', '_veAccountTypeForScope', '_veAccountTypeFieldHtml',
  '_veMarkOnlineDetectStale'
];

function opFieldId(pid, key) {
  return 'veOp_' + String(pid || '').replace(/[^A-Za-z0-9_]/g, '_') + '_' + String(key || '');
}

function makeVeSandbox(opts) {
  opts = opts || {};
  const toasts = [];
  const dom = opts.dom || {};
  const engines = opts.engines || [];
  const state = {
    step: 13,
    voiceEngine: Object.assign({
      kind: 'ONLINE_SERVICE', engineId: '', enginesCache: engines,
      local: { baseUrl: '', perEngine: {} },
      online: { providerId: '', apiKeyPresent: false },
      localDetect: {}, onlineDetect: {}, onlineDetectReq: {}, onlineDetectPending: {},
      onlineDetectedAt: 0, modeDetect: null, reachable: false, tested: false
    }, opts.ve || {})
  };
  const sb = {
    console, String, Number, Array, Object, JSON, Math, Date, RegExp, Error, Promise, Boolean, isNaN, isFinite,
    parseInt, parseFloat, setTimeout, clearTimeout,
    state,
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    esc: function (s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); },
    toast: function (msg, isErr) { toasts.push({ msg: String(msg), isErr: !!isErr }); },
    renderVoiceEngineStep: function () { sb._renderCalls++; },
    _renderCalls: 0,
    _toasts: toasts
  };
  sb.window = sb;
  sb.self = sb;
  sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of VE_HELPER_FNS) code += '\n' + extractFn(n);
  vm.runInContext(code, sb);
  return sb;
}

describe('P0-A 在线面板账户类型完全动态化', function () {
  const CASES = [
    { label: 'payg+subscription', allowed: ['payg', 'subscription'], requires: true, options: ['payg', 'subscription'], placeholder: true },
    { label: 'free', allowed: ['free'], requires: true, options: ['free'], placeholder: true },
    { label: 'enterprise', allowed: ['enterprise'], requires: true, options: ['enterprise'], placeholder: true },
    { label: 'payg+enterprise', allowed: ['payg', 'enterprise'], requires: true, options: ['payg', 'enterprise'], placeholder: true },
    { label: 'unknown+free', allowed: ['unknown', 'free'], requires: false, options: ['unknown', 'free'], placeholder: false, defaultScope: 'unknown' },
    { label: 'empty', allowed: [], requires: false, htmlEmpty: true, defaultScope: 'unknown' },
    { label: 'unknown-only', allowed: ['unknown'], requires: false, htmlEmpty: true, defaultScope: 'unknown' }
  ];

  for (const c of CASES) {
    test('在线面板字段与 scope：' + c.label, function () {
      const pid = 'provider-x';
      const eng = { id: pid, providerId: pid, kind: 'ONLINE_SERVICE', online: true, implemented: true, allowedAccountTypes: c.allowed };
      const fieldId = opFieldId(pid, 'accountType');
      const dom = { [fieldId]: { value: '' } };
      const sb = makeVeSandbox({ engines: [eng], dom: dom });
      // 允许通过全局 _veOpEngine 找到引擎
      sb.state.voiceEngine.enginesCache = [eng];

      expect(sb._veRequiresAccountType(eng)).toBe(c.requires);

      const html = sb._veAccountTypeFieldHtml(pid, eng);
      if (c.htmlEmpty) {
        expect(html).toBe('');
      } else {
        const optVals = [];
        let m;
        const re = /value="([^"]*)"/g;
        while ((m = re.exec(html)) !== null) optVals.push(m[1]);
        if (c.placeholder) {
          expect(optVals[0]).toBe('');
          expect(html).toContain('请选择账户类型');
          expect(optVals.slice(1)).toEqual(c.options);
        } else {
          expect(optVals).toEqual(c.options);
          expect(html).not.toContain('请选择账户类型');
        }
        // 绝不应出现当前能力未允许的类型
        for (const known of ['payg', 'subscription', 'free', 'enterprise']) {
          if (c.allowed.indexOf(known) < 0) {
            expect(html).not.toMatch(new RegExp('value="' + known + '"'));
            expect(html).not.toContain('（' + known + '）');
          }
        }
        if (c.allowed.indexOf('unknown') >= 0) {
          expect(html).toContain('value="unknown"');
          if (c.allowed.length > 1) expect(html).toMatch(/<option value="unknown"[^>]*selected/);
          if (c.allowed.indexOf('free') >= 0) expect(html).toContain('value="free"');
        }
        if (c.allowed.indexOf('enterprise') >= 0) expect(html).toContain('企业（enterprise）');
        if (c.allowed.indexOf('free') >= 0) expect(html).toContain('免费（free）');
      }

      // 缺省（未选）时的 scope
      dom[fieldId].value = '';
      expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe(c.defaultScope || '');

      // 每个允许的类型都可选择并提交
      for (const t of c.allowed) {
        if (t === 'unknown' && c.requires) continue;
        dom[fieldId].value = t;
        expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe(t);
      }

      // 任何非法值必须返回空，阻止创建/复用/使用；空允许列表保持原行为（中性 unknown，不强制）
      if (!c.allowed.length) {
        for (const t of ['payg', 'subscription', 'free', 'enterprise', 'bogus']) {
          dom[fieldId].value = t;
          expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('unknown');
        }
      } else {
        const illegal = ['payg', 'subscription', 'free', 'enterprise', 'bogus'].filter(function (t) { return c.allowed.indexOf(t) < 0; });
        for (const t of illegal) {
          dom[fieldId].value = t;
          expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('');
        }
      }
      // 必选能力下 unknown 也必须阻止
      if (c.requires) {
        dom[fieldId].value = 'unknown';
        expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('');
      }
    });
  }

  // 便携断言辅助（避免依赖未定义方法）
  test('在线面板：unknown 与其它合法类型共存时保留 unknown 语义且不隐藏其它选项', function () {
    const pid = 'provider-mix';
    const eng = { id: pid, providerId: pid, kind: 'ONLINE_SERVICE', online: true, implemented: true, allowedAccountTypes: ['unknown', 'free'] };
    const fieldId = opFieldId(pid, 'accountType');
    const dom = { [fieldId]: { value: 'free' } };
    const sb = makeVeSandbox({ engines: [eng], dom: dom });
    expect(sb._veRequiresAccountType(eng)).toBe(false);
    const html = sb._veAccountTypeFieldHtml(pid, eng);
    expect(html).toContain('value="unknown"');
    expect(html).toContain('value="free"');
    expect(html).toMatch(/<option value="free"[^>]*selected/);
    expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('free');
    dom[fieldId].value = 'unknown';
    expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('unknown');
    dom[fieldId].value = 'payg';
    expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('');
  });

  test('在线面板：未知但合法的自定义类型可显示、选择、提交；标签/提示不把 payg/subscription 当全集', function () {
    const pid = 'provider-custom';
    const eng = { id: pid, providerId: pid, kind: 'ONLINE_SERVICE', online: true, implemented: true, allowedAccountTypes: ['partner-tier'] };
    const fieldId = opFieldId(pid, 'accountType');
    const dom = { [fieldId]: { value: 'partner-tier' } };
    const sb = makeVeSandbox({ engines: [eng], dom: dom });
    expect(sb._veRequiresAccountType(eng)).toBe(true);
    const html = sb._veAccountTypeFieldHtml(pid, eng);
    expect(html).toContain('value="partner-tier"');
    expect(html).toContain('partner-tier');
    expect(html).not.toContain('payg');
    expect(html).not.toContain('subscription');
    expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('partner-tier');
    dom[fieldId].value = 'payg';
    expect(sb._veAccountTypeForScope(pid, sb._veOpEngine(pid))).toBe('');
  });

  test('在线面板：Qwen/MiniMax 专用面板接入公共账户类型字段，公共逻辑无硬编码选项', function () {
    expect(scriptSrc).toContain("_veAccountTypeFieldHtml('aliyun-qwen', e)");
    expect(scriptSrc).toContain("_veAccountTypeFieldHtml('aliyun-minimax', e)");
    expect(scriptSrc).not.toMatch(/<select id="veOp_[^"]*accountType"[sS]*?<option value="payg"/);
    expect(scriptSrc).not.toMatch(/opts += '<option value="(?:payg|subscription|free|enterprise)"/);
  });
});

const SETTINGS_FNS = [
  '_aiCredSetMessage', '_aiCredReason', '_aiCredClear', '_aiCredFillSelect',
  '_aiCredCapLabel', '_aiCredCredLabel', '_aiCredFindCap', '_aiCredFindCred',
  '_aiCredSelectedCred', '_aiCredSelectedCap', '_aiCredRegionsForCap', '_aiCredRegionsForIssuer',
  '_aiCredNormalizeAccountTypes', '_aiCredAllowedAccountTypesForCap', '_aiCredAllowedAccountTypesForIssuer',
  '_aiCredAccountTypeLabel', '_aiCredResolveAccountType', '_aiCredFillAccountSelect',
  '_aiCredAccountBlock', '_aiCredAccountAllowedForSelect', '_aiCredFillRegion',
  '_aiCredSyncRegionForCap', '_aiCredSelectedScopeCred', '_aiCredSyncAccountForCap',
  '_aiCredSyncScopeMeta', '_aiCredBindSync', '_aiCredFillSelects', '_aiCredExplicitAccountBlock',
  '_aiCredRefreshOnlineVoice', '_aiCredAssignWorkspace', '_aiCredBuildCreatePayload'
];
const SETTINGS_WIN_FNS = ['aiCredAdoptLegacy', 'aiCredCreateSecret', 'aiCredUpdateScope'];

function makeSelect(id) {
  const sel = {
    id: id, _children: [], _listeners: {}, _value: '',
    get children() { return this._children; },
    get options() { return this._children; },
    get firstChild() { return this._children[0] || null; },
    get value() { return this._value; },
    set value(v) { this._value = String(v == null ? '' : v); },
    appendChild: function (o) {
      this._children.push(o);
      if (this._children.length === 1 && !this._value) this._value = o.value;
      return o;
    },
    removeChild: function (o) {
      const i = this._children.indexOf(o);
      if (i >= 0) this._children.splice(i, 1);
      if (i === 0) this._value = this._children[0] ? this._children[0].value : '';
      return o;
    },
    addEventListener: function (ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
    dispatch: function (ev) { (this._listeners[ev] || []).forEach(function (fn) { fn(); }); }
  };
  return sel;
}

const SETTINGS_CAPS = [
  { capabilityId: 'tts:free', issuer: 'iss-free', surface: 'voice-online', providerId: 'p-free', pilot: true, requirements: { regions: ['cn'], allowedAccountTypes: ['free'] } },
  { capabilityId: 'tts:enterprise', issuer: 'iss-ent', surface: 'voice-online', providerId: 'p-ent', pilot: true, requirements: { regions: ['global'], allowedAccountTypes: ['enterprise', 'payg'] } },
  { capabilityId: 'tts:enterprise-extra', issuer: 'iss-ent', surface: 'voice-online', providerId: 'p-ent2', pilot: true, requirements: { regions: ['cn'], allowedAccountTypes: ['free'] } },
  { capabilityId: 'tts:mixed', issuer: 'iss-mix', surface: 'voice-online', providerId: 'p-mix', pilot: true, requirements: { regions: ['cn'], allowedAccountTypes: ['unknown', 'free'] } },
  { capabilityId: 'tts:required', issuer: 'iss-req', surface: 'voice-online', providerId: 'p-req', pilot: true, requirements: { regions: ['cn'], allowedAccountTypes: ['payg', 'subscription'] } },
  { capabilityId: 'tts:empty', issuer: 'iss-empty', surface: 'voice-online', providerId: 'p-empty', pilot: true, requirements: { regions: ['cn'], allowedAccountTypes: [] } },
  { capabilityId: 'tts:unknown', issuer: 'iss-unk', surface: 'voice-online', providerId: 'p-unk', pilot: true, requirements: { regions: ['cn'], allowedAccountTypes: ['unknown'] } }
];
const SETTINGS_CREDS = [
  { credentialId: 'cred_free', issuer: 'iss-free', status: 'active', authScheme: 'bearer', label: 'Free', credentialVersion: 1, scope: { accountType: 'free', region: 'cn' } },
  { credentialId: 'cred_ent', issuer: 'iss-ent', status: 'active', authScheme: 'bearer', label: 'Ent', credentialVersion: 1, scope: { accountType: 'enterprise', region: 'global' } },
  { credentialId: 'cred_mix', issuer: 'iss-mix', status: 'active', authScheme: 'bearer', label: 'Mix', credentialVersion: 1, scope: { accountType: 'unknown', region: 'cn' } },
  { credentialId: 'cred_req', issuer: 'iss-req', status: 'active', authScheme: 'bearer', label: 'Req', credentialVersion: 1, scope: { accountType: 'payg', region: 'cn' } },
  { credentialId: 'cred_empty', issuer: 'iss-empty', status: 'active', authScheme: 'bearer', label: 'Empty', credentialVersion: 1, scope: { accountType: 'unknown', region: 'cn' } }
];

function makeSettingsSandbox() {
  const ids = [
    'aiCredAdoptCap', 'aiCredCreateCap', 'aiCredBindCap', 'aiCredBindCred',
    'aiCredRotateCred', 'aiCredScopeCred', 'aiCredAuthSchemeCred', 'aiCredAuthSchemeValue',
    'aiCredAdoptRegion', 'aiCredCreateRegion', 'aiCredScopeRegion',
    'aiCredAdoptAccount', 'aiCredCreateAccount', 'aiCredScopeAccount'
  ];
  const dom = {};
  ids.forEach(function (id) { dom[id] = makeSelect(id); });
  dom.aiCredMessage = { textContent: '' };
  dom.aiCredAdoptConfirm = { checked: false };
  dom.aiCredScopeConfirm = { checked: false };
  dom.aiCredCreateSecret = { value: '' };
  dom.aiCredCreateLabel = { value: '' };
  dom.aiCredAdoptWorkspace = { value: '' };
  dom.aiCredCreateWorkspace = { value: '' };
  const toasts = [];
  const calls = { adopt: [], create: [], updateScope: [] };
  const sb = {
    console, String, Number, Array, Object, JSON, Math, Date, RegExp, Error, Promise, Boolean, isNaN, isFinite,
    parseInt, parseFloat, setTimeout, clearTimeout,
    state: {},
    document: {
      createElement: function () { return { value: '', textContent: '', selected: false, style: {} }; },
      getElementById: function (id) { return Object.prototype.hasOwnProperty.call(dom, id) ? dom[id] : null; }
    },
    toast: function (msg) { toasts.push(String(msg)); },
    _aiCredState: { capabilities: SETTINGS_CAPS, credentials: SETTINGS_CREDS, statusByCap: {} },
    _toasts: toasts, _calls: calls, _dom: dom
  };
  sb.window = sb;
  sb.self = sb;
  sb.global = sb;
  sb.api = {
    aiCredentialAdoptLegacy: function (p) { calls.adopt.push(JSON.parse(JSON.stringify(p))); return Promise.resolve({ ok: true, credentialId: 'cred_adopted' }); },
    aiCredentialSecretInput: function (p) { calls.create.push(JSON.parse(JSON.stringify(p))); return Promise.resolve({ ok: true, credentialId: 'cred_created' }); },
    aiCredentialUpdateScope: function (p) { calls.updateScope.push(JSON.parse(JSON.stringify(p))); return Promise.resolve({ ok: true, scope: p.scope || {} }); }
  };
  vm.createContext(sb);
  let code = '';
  for (const n of SETTINGS_FNS) code += '\n' + extractFn(n);
  for (const n of SETTINGS_WIN_FNS) code += '\n' + extractWindowFn(n);
  vm.runInContext(code, sb);
  sb.aiCredRefresh = function () { return Promise.resolve(); };
  return sb;
}

function optValues(sel) { return sel.options.map(function (o) { return String(o.value); }); }
function optTexts(sel) { return sel.options.map(function (o) { return String(o.textContent); }); }

describe('P0-A AI 凭据设置页三入口动态账户类型', function () {
  test('能力切换动态重生成选项：free/enterprise/混合/空/unknown，且清理非法旧值', function () {
    const sb = makeSettingsSandbox();
    sb._aiCredFillSelects();
    const dom = sb._dom;

    // create 入口：free 能力
    dom.aiCredCreateCap.value = 'tts:free';
    dom.aiCredCreateCap.dispatch('change');
    expect(optValues(dom.aiCredCreateAccount)).toEqual(['', 'free']);
    expect(dom.aiCredCreateAccount.value).toBe('');
    expect(optTexts(dom.aiCredCreateAccount)[1]).toContain('free');
    expect(optTexts(dom.aiCredCreateAccount).join('|')).not.toContain('payg');
    expect(optTexts(dom.aiCredCreateAccount).join('|')).not.toContain('subscription');

    // 选择 free 后切到 enterprise+payg：旧值 free 非法，必须清空为必选占位符
    dom.aiCredCreateAccount.value = 'free';
    dom.aiCredCreateCap.value = 'tts:enterprise';
    dom.aiCredCreateCap.dispatch('change');
    expect(optValues(dom.aiCredCreateAccount)).toEqual(['', 'enterprise', 'payg']);
    expect(dom.aiCredCreateAccount.value).toBe('');
    expect(optTexts(dom.aiCredCreateAccount)[1]).toContain('enterprise');

    // 切到混合 unknown+free：不强制，保留 unknown 语义且 free 可主动选择
    dom.aiCredCreateCap.value = 'tts:mixed';
    dom.aiCredCreateCap.dispatch('change');
    expect(optValues(dom.aiCredCreateAccount)).toEqual(['unknown', 'free']);
    expect(dom.aiCredCreateAccount.value).toBe('unknown');
    dom.aiCredCreateAccount.value = 'free';
    expect(sb._aiCredResolveAccountType(sb._aiCredAllowedAccountTypesForCap(sb._aiCredSelectedCap('aiCredCreateCap')), dom.aiCredCreateAccount.value)).toBe('free');

    // 切到空列表：中性 unknown，不强制，绝不回退 payg/subscription
    dom.aiCredCreateCap.value = 'tts:empty';
    dom.aiCredCreateCap.dispatch('change');
    expect(optValues(dom.aiCredCreateAccount)).toEqual(['unknown']);
    expect(dom.aiCredCreateAccount.value).toBe('unknown');

    // 切到仅 unknown：不显示其它类型
    dom.aiCredCreateCap.value = 'tts:unknown';
    dom.aiCredCreateCap.dispatch('change');
    expect(optValues(dom.aiCredCreateAccount)).toEqual(['unknown']);

    // adopt 入口同样动态（且切换时清理非法旧值）
    dom.aiCredAdoptCap.value = 'tts:free';
    dom.aiCredAdoptCap.dispatch('change');
    expect(optValues(dom.aiCredAdoptAccount)).toEqual(['', 'free']);
    dom.aiCredAdoptAccount.value = 'free';
    dom.aiCredAdoptCap.value = 'tts:required';
    dom.aiCredAdoptCap.dispatch('change');
    expect(optValues(dom.aiCredAdoptAccount)).toEqual(['', 'payg', 'subscription']);
    expect(dom.aiCredAdoptAccount.value).toBe('');

    // scope 入口按所选凭据 issuer 聚合其 capabilities 的允许列表
    dom.aiCredScopeCred.value = 'cred_ent';
    dom.aiCredScopeCred.dispatch('change');
    expect(optValues(dom.aiCredScopeAccount)).toEqual(['', 'enterprise', 'payg', 'free']);
    // 凭据已存合法账户类型 enterprise：切换时保留，不清空
    expect(dom.aiCredScopeAccount.value).toBe('enterprise');
    dom.aiCredScopeCred.value = 'cred_mix';
    dom.aiCredScopeCred.dispatch('change');
    expect(optValues(dom.aiCredScopeAccount)).toEqual(['unknown', 'free']);
    expect(dom.aiCredScopeAccount.value).toBe('unknown');
    dom.aiCredScopeCred.value = 'cred_empty';
    dom.aiCredScopeCred.dispatch('change');
    expect(optValues(dom.aiCredScopeAccount)).toEqual(['unknown']);
    dom.aiCredScopeCred.value = 'cred_req';
    dom.aiCredScopeCred.dispatch('change');
    expect(optValues(dom.aiCredScopeAccount)).toEqual(['', 'payg', 'subscription']);
    expect(dom.aiCredScopeAccount.value).toBe('payg');
  });

  test('新建入口：free/enterprise 提交成功；未选/unknown/越界值阻止且提示不写死 payg/subscription', async function () {
    const sb = makeSettingsSandbox();
    sb._aiCredFillSelects();
    const dom = sb._dom;
    dom.aiCredCreateCap.value = 'tts:free';
    dom.aiCredCreateCap.dispatch('change');
    dom.aiCredCreateSecret.value = 'sk-mock-test-secret';

    // 未选：阻止
    await sb.window.aiCredCreateSecret();
    expect(sb._calls.create.length).toBe(0);
    expect(dom.aiCredMessage.textContent).toContain('free');
    expect(dom.aiCredMessage.textContent).not.toContain('payg');
    expect(dom.aiCredMessage.textContent).not.toContain('subscription');

    // free：成功提交
    dom.aiCredCreateAccount.value = 'free';
    await sb.window.aiCredCreateSecret();
    expect(sb._calls.create.length).toBe(1);
    expect(sb._calls.create[0].scope.accountType).toBe('free');
    expect(dom.aiCredCreateSecret.value).toBe('');

    // enterprise+payg 能力：非法值 free/unknown/空全部阻止
    dom.aiCredCreateCap.value = 'tts:enterprise';
    dom.aiCredCreateCap.dispatch('change');
    dom.aiCredCreateSecret.value = 'sk-mock-test-secret';
    for (const bad of ['', 'unknown', 'free', 'subscription']) {
      dom.aiCredCreateAccount.value = bad;
      await sb.window.aiCredCreateSecret();
      expect(sb._calls.create.length).toBe(1);
      expect(dom.aiCredMessage.textContent).toContain('enterprise / payg');
    }
    dom.aiCredCreateAccount.value = 'enterprise';
    await sb.window.aiCredCreateSecret();
    expect(sb._calls.create.length).toBe(2);
    expect(sb._calls.create[1].scope.accountType).toBe('enterprise');
  });

  test('复用入口：动态账户类型通过，非法值与必选缺失阻止，adopt scope 正确传递', async function () {
    const sb = makeSettingsSandbox();
    sb._aiCredFillSelects();
    const dom = sb._dom;
    dom.aiCredAdoptCap.value = 'tts:enterprise';
    dom.aiCredAdoptCap.dispatch('change');

    dom.aiCredAdoptConfirm.checked = true;
    for (const bad of ['', 'unknown', 'free', 'subscription']) {
      dom.aiCredAdoptAccount.value = bad;
      await sb.window.aiCredAdoptLegacy();
      expect(sb._calls.adopt.length).toBe(0);
      expect(dom.aiCredMessage.textContent).toContain('enterprise / payg');
      dom.aiCredAdoptConfirm.checked = true;
    }
    dom.aiCredAdoptAccount.value = 'enterprise';
    await sb.window.aiCredAdoptLegacy();
    expect(sb._calls.adopt.length).toBe(1);
    expect(sb._calls.adopt[0].scope.accountType).toBe('enterprise');
    expect(sb._calls.adopt[0].targetCapabilityId).toBe('tts:enterprise');

    // free 能力：free 通过，提示文案动态
    dom.aiCredAdoptCap.value = 'tts:free';
    dom.aiCredAdoptCap.dispatch('change');
    dom.aiCredAdoptAccount.value = 'payg';
    dom.aiCredAdoptConfirm.checked = true;
    await sb.window.aiCredAdoptLegacy();
    expect(sb._calls.adopt.length).toBe(1);
    expect(dom.aiCredMessage.textContent).toContain('free');
    expect(dom.aiCredMessage.textContent).not.toContain('payg');
    dom.aiCredAdoptAccount.value = 'free';
    dom.aiCredAdoptConfirm.checked = true;
    await sb.window.aiCredAdoptLegacy();
    expect(sb._calls.adopt.length).toBe(2);
    expect(sb._calls.adopt[1].scope.accountType).toBe('free');
  });

  test('作用域更新入口：按 issuer 聚合校验，free/unknown 合法，必选缺失与越界阻止，最终交由后端 Policy', async function () {
    const sb = makeSettingsSandbox();
    sb._aiCredFillSelects();
    const dom = sb._dom;

    // 混合能力（含 unknown + free）：free 与 unknown 都可提交
    dom.aiCredScopeCred.value = 'cred_mix';
    dom.aiCredScopeCred.dispatch('change');
    dom.aiCredScopeConfirm.checked = true;
    dom.aiCredScopeAccount.value = 'free';
    await sb.window.aiCredUpdateScope();
    expect(sb._calls.updateScope.length).toBe(1);
    expect(sb._calls.updateScope[0].scope.accountType).toBe('free');
    dom.aiCredScopeConfirm.checked = true;
    dom.aiCredScopeAccount.value = 'unknown';
    await sb.window.aiCredUpdateScope();
    expect(sb._calls.updateScope.length).toBe(2);
    expect(sb._calls.updateScope[1].scope.accountType).toBe('unknown');

    // 必选能力（payg+subscription）：空白/unknown/越界全部阻止
    dom.aiCredScopeCred.value = 'cred_req';
    dom.aiCredScopeCred.dispatch('change');
    for (const bad of ['', 'unknown', 'free', 'enterprise']) {
      dom.aiCredScopeConfirm.checked = true;
      dom.aiCredScopeAccount.value = bad;
      await sb.window.aiCredUpdateScope();
      expect(sb._calls.updateScope.length).toBe(2);
      expect(dom.aiCredMessage.textContent).toContain('payg / subscription');
    }
    dom.aiCredScopeConfirm.checked = true;
    dom.aiCredScopeAccount.value = 'subscription';
    await sb.window.aiCredUpdateScope();
    expect(sb._calls.updateScope.length).toBe(3);
    expect(sb._calls.updateScope[2].scope.accountType).toBe('subscription');

    // issuer 聚合（enterprise/payg/free）：enterprise 合法，subscription 阻止
    dom.aiCredScopeCred.value = 'cred_ent';
    dom.aiCredScopeCred.dispatch('change');
    for (const bad of ['', 'unknown', 'subscription']) {
      dom.aiCredScopeConfirm.checked = true;
      dom.aiCredScopeAccount.value = bad;
      await sb.window.aiCredUpdateScope();
      expect(sb._calls.updateScope.length).toBe(3);
      expect(dom.aiCredMessage.textContent).toContain('enterprise / payg / free');
    }
    dom.aiCredScopeConfirm.checked = true;
    dom.aiCredScopeAccount.value = 'enterprise';
    await sb.window.aiCredUpdateScope();
    expect(sb._calls.updateScope.length).toBe(4);
    expect(sb._calls.updateScope[3].scope.accountType).toBe('enterprise');

    // 空允许列表：保持原行为，中性 unknown 不强制
    dom.aiCredScopeCred.value = 'cred_empty';
    dom.aiCredScopeCred.dispatch('change');
    dom.aiCredScopeConfirm.checked = true;
    await sb.window.aiCredUpdateScope();
    expect(sb._calls.updateScope.length).toBe(5);
    expect(sb._calls.updateScope[4].scope.accountType).toBe('unknown');
  });

  test('公共逻辑无静态公共账户类型全集选项', function () {
    const scopeSel = idxHtml.match(/<select id="aiCredScopeAccount">[\s\S]*?<\/select>/);
    const adoptSel = idxHtml.match(/<select id="aiCredAdoptAccount">[\s\S]*?<\/select>/);
    const createSel = idxHtml.match(/<select id="aiCredCreateAccount">[\s\S]*?<\/select>/);
    for (const s of [scopeSel, adoptSel, createSel]) {
      expect(s).toBeTruthy();
      expect(s[0]).not.toContain('<option');
    }
  });
});

const policy = require('../electron/ai/policy');
const catalog = require('../electron/ai/capability-catalog');

describe('P0-A 后端 Policy 不弱化', function () {
  function makeCred(cap, accountType) {
    return {
      credentialId: 'cred_policy_x', issuer: cap.issuer, status: 'active', authScheme: cap.authScheme,
      scope: { region: 'global', workspaceId: null, accountType: accountType, productScope: [cap.apiProduct], apiProducts: [cap.apiProduct] }
    };
  }
  test('真实 MiniMax 能力：payg/subscription 通过，unknown 与越界类型失败关闭', function () {
    const cap = catalog.getCapability('tts:minimax-native.content');
    for (const t of ['payg', 'subscription']) {
      const r = policy.evaluatePolicy({ capability: cap, credential: makeCred(cap, t), credentialRef: { credentialId: 'cred_policy_x', issuer: cap.issuer }, context: {} });
      expect(r.ok, t).toBe(true);
    }
    const unk = policy.evaluatePolicy({ capability: cap, credential: makeCred(cap, 'unknown'), credentialRef: { credentialId: 'cred_policy_x', issuer: cap.issuer }, context: {} });
    expect(unk.ok).toBe(false);
    expect(unk.reasonCode).toBe('account_type_unconfirmed');
    const ent = policy.evaluatePolicy({ capability: cap, credential: makeCred(cap, 'enterprise'), credentialRef: { credentialId: 'cred_policy_x', issuer: cap.issuer }, context: {} });
    expect(ent.ok).toBe(false);
    expect(ent.reasonCode).toBe('scope_mismatch');
    expect(ent.scopeDetail && ent.scopeDetail.field).toBe('account_type');
  });
  test('虚拟能力 allowedAccountTypes 变化时 Policy 动态生效（不写死、不放宽）', function () {
    const base = catalog.getCapability('tts:minimax-native.content');
    const capEnt = JSON.parse(JSON.stringify(base));
    capEnt.requirements.allowedAccountTypes = ['enterprise', 'payg'];
    for (const t of ['enterprise', 'payg']) {
      const r = policy.evaluatePolicy({ capability: capEnt, credential: makeCred(capEnt, t), credentialRef: { credentialId: 'cred_policy_x', issuer: capEnt.issuer }, context: {} });
      expect(r.ok, t).toBe(true);
    }
    const sub = policy.evaluatePolicy({ capability: capEnt, credential: makeCred(capEnt, 'subscription'), credentialRef: { credentialId: 'cred_policy_x', issuer: capEnt.issuer }, context: {} });
    expect(sub.ok).toBe(false);
    expect(sub.reasonCode).toBe('scope_mismatch');
    const unk = policy.evaluatePolicy({ capability: capEnt, credential: makeCred(capEnt, 'unknown'), credentialRef: { credentialId: 'cred_policy_x', issuer: capEnt.issuer }, context: {} });
    expect(unk.ok).toBe(false);
    expect(unk.reasonCode).toBe('account_type_unconfirmed');

    const capOpt = JSON.parse(JSON.stringify(base));
    capOpt.requirements.allowedAccountTypes = ['unknown', 'payg'];
    const unkOk = policy.evaluatePolicy({ capability: capOpt, credential: makeCred(capOpt, 'unknown'), credentialRef: { credentialId: 'cred_policy_x', issuer: capOpt.issuer }, context: {} });
    expect(unkOk.ok).toBe(true);
    const entBad = policy.evaluatePolicy({ capability: capOpt, credential: makeCred(capOpt, 'enterprise'), credentialRef: { credentialId: 'cred_policy_x', issuer: capOpt.issuer }, context: {} });
    expect(entBad.ok).toBe(false);
    expect(entBad.reasonCode).toBe('scope_mismatch');
  });
});

// ================= P0-B 真实异步时序竞态 =================

const RACE_FNS = [
  '_veAvailabilityView', '_veOnlineStatusView', '_veOnlineStatusToDetect', '_veModeDetectInfo',
  '_veAllowedAccountTypes', '_veRequiresAccountType', '_veAccountTypeLabel', '_veAccountTypeSelection',
  '_veAccountTypeForScope', '_veAccountTypeFieldHtml', '_veOpFieldId', '_veOpEngine',
  '_veOpReadControl', '_veOpErrorText', '_veMarkOnlineDetectStale', '_aiCredRefreshOnlineVoice'
];
const RACE_WIN_FNS = ['voiceEngineDetectOnlineEngine', 'voiceEngineDetectAllOnline', 'voiceOnlineGenericSaveConfig', 'voiceOnlineAccountTypeChange'];

function makeRaceSandbox(opts) {
  opts = opts || {};
  const engines = [
    { id: 'aliyun-qwen', providerId: 'aliyun-qwen', label: 'Qwen', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] },
    { id: 'aliyun-minimax', providerId: 'aliyun-minimax', label: 'MiniMax', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'subscription'] },
    { id: 'deepseek', providerId: 'deepseek', label: 'DeepSeek', kind: 'ONLINE_SERVICE', online: true, implemented: true, defaults: {}, allowedAccountTypes: ['payg', 'unknown'] },
    { id: 'disabled-online', providerId: 'disabled-online', label: 'Disabled', kind: 'ONLINE_SERVICE', online: true, implemented: false, defaults: {} }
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
    console, String, Number, Array, Object, JSON, Math, Date, RegExp, Error, Promise, Boolean, isNaN, isFinite,
    parseInt, parseFloat, setTimeout, clearTimeout,
    state,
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
  sb.api = {
    voiceOnlineQwenConfig: function () { return makeDeferred('aliyun-qwen'); },
    voiceOnlineQwenStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineMinimaxConfig: function () { return makeDeferred('aliyun-minimax'); },
    voiceOnlineMinimaxStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineProviderConfig: function (id) { return makeDeferred(id); },
    voiceOnlineProviderStatus: function () { return Promise.resolve({ ok: true, status: { configured: false, ready: false, reason: 'no-api-key' } }); },
    voiceOnlineProviderSave: function () { return Promise.resolve({ ok: true }); }
  };
  sb.window = sb;
  sb.self = sb;
  sb.global = sb;
  vm.createContext(sb);
  let code = '';
  for (const n of RACE_FNS) code += '\n' + extractFn(n);
  for (const n of RACE_WIN_FNS) code += '\n' + extractWindowFn(n);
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

describe('P0-B 检测请求过期写入竞态（真实异步时序）', function () {
  test('旧请求早到：不写 config/binding/detect、不清 pending、不触发 UI', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;
    const pOld = sb.voiceEngineDetectOnlineEngine('deepseek');
    const pNew = sb.voiceEngineDetectOnlineEngine('deepseek');
    const d0 = sb._callsOf('deepseek')[0];
    const d1 = sb._callsOf('deepseek')[1];
    expect(ve.onlineDetectPending.deepseek).toBe(true);

    const renderBefore = sb._renderCalls;
    d0.resolve(successResp({ modelId: 'old-model' }, { credentialId: 'cred_old' }, true));
    await pOld;
    await flush(1);
    expect(ve.online.providerConfigs).toBeUndefined();
    expect(ve.online.providerBindings).toBeUndefined();
    expect(ve.onlineDetect.deepseek).toBeUndefined();
    expect(ve.onlineDetectPending.deepseek).toBe(true);
    expect(sb._renderCalls).toBe(renderBefore);

    d1.resolve(successResp({ modelId: 'new-model' }, { credentialId: 'cred_new' }, true));
    await pNew;
    await flush(1);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'new-model' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_new' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(sb._renderCalls).toBe(renderBefore + 1);
  });

  test('旧请求晚到成功：不得覆盖最新 config/binding/detect/pending/apiKeyPresent/modeDetect/UI', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;
    const pOld = sb.voiceEngineDetectOnlineEngine('deepseek');
    const pNew = sb.voiceEngineDetectOnlineEngine('deepseek');
    const d0 = sb._callsOf('deepseek')[0];
    const d1 = sb._callsOf('deepseek')[1];

    d1.resolve(successResp({ modelId: 'new-model' }, { credentialId: 'cred_new' }, true));
    await pNew;
    await flush(1);
    expect(ve.online.apiKeyPresent).toBe(true);
    expect(ve.modeDetect.online.status).toBe('available');
    const renderAfterNew = sb._renderCalls;

    d0.resolve({ ok: true, config: { modelId: 'stale-model' }, credentialBinding: { credentialId: 'cred_stale' }, status: { configured: false, ready: false, reason: 'no-api-key' } });
    await pOld;
    await flush(1);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'new-model' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_new' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetect.deepseek.code).toBe('configured');
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.online.apiKeyPresent).toBe(true);
    expect(ve.modeDetect.online.status).toBe('available');
    expect(sb._renderCalls).toBe(renderAfterNew);
  });

  test('新请求失败或异常时旧成功响应不得写回 config/binding/detect/pending/UI', async function () {
    for (const mode of ['resolve-fail', 'reject']) {
      const sb = makeRaceSandbox();
      const ve = sb.ve;
      ve.online.providerConfigs = { deepseek: { modelId: 'origin' } };
      ve.online.providerBindings = { deepseek: { credentialId: 'cred_origin' } };
      ve.onlineDetect.deepseek = { engineId: 'deepseek', available: true, code: 'configured', reason: 'old', stale: false, verified: false };

      const pOld = sb.voiceEngineDetectOnlineEngine('deepseek');
      const pNew = sb.voiceEngineDetectOnlineEngine('deepseek');
      const d0 = sb._callsOf('deepseek')[0];
      const d1 = sb._callsOf('deepseek')[1];

      if (mode === 'reject') d1.reject(new Error('mock network boom'));
      else d1.resolve({ ok: false, error: { message: 'mock policy fail' } });
      await pNew;
      await flush(1);
      expect(ve.onlineDetect.deepseek.code, mode).toBe('detect-failed');
      expect(ve.onlineDetect.deepseek.available, mode).toBe(false);
      expect(ve.onlineDetectPending.deepseek, mode).toBe(false);
      expect(ve.online.providerConfigs.deepseek, mode).toMatchObject({ modelId: 'origin' });
      expect(ve.online.providerBindings.deepseek, mode).toMatchObject({ credentialId: 'cred_origin' });
      const renderAfterNew = sb._renderCalls;

      d0.resolve(successResp({ modelId: 'stale-old' }, { credentialId: 'cred_stale' }, true));
      await pOld;
      await flush(1);
      expect(ve.online.providerConfigs.deepseek, mode).toMatchObject({ modelId: 'origin' });
      expect(ve.online.providerBindings.deepseek, mode).toMatchObject({ credentialId: 'cred_origin' });
      expect(ve.onlineDetect.deepseek.code, mode).toBe('detect-failed');
      expect(ve.onlineDetect.deepseek.available, mode).toBe(false);
      expect(ve.onlineDetectPending.deepseek, mode).toBe(false);
      expect(sb._renderCalls, mode).toBe(renderAfterNew);
    }
  });

  test('Qwen/MiniMax 专用 config/binding：旧成功响应不得覆盖最新值与检测状态', async function () {
    for (const spec of [
      { id: 'aliyun-qwen', cfgField: 'qwenConfig', bindField: 'qwenBinding' },
      { id: 'aliyun-minimax', cfgField: 'minimaxConfig', bindField: 'minimaxBinding' }
    ]) {
      const sb = makeRaceSandbox();
      const ve = sb.ve;
      const pOld = sb.voiceEngineDetectOnlineEngine(spec.id);
      const pNew = sb.voiceEngineDetectOnlineEngine(spec.id);
      const d0 = sb._callsOf(spec.id)[0];
      const d1 = sb._callsOf(spec.id)[1];

      d1.resolve(successResp({ workspaceId: 'ws_new', region: 'cn' }, { region: 'cn', credentialId: 'cred_new' }, true));
      await pNew;
      await flush(1);
      expect(ve.online[spec.cfgField]).toMatchObject({ workspaceId: 'ws_new' });
      expect(ve.online[spec.bindField]).toMatchObject({ credentialId: 'cred_new' });
      expect(ve.onlineDetect[spec.id].available).toBe(true);
      const renderAfterNew = sb._renderCalls;

      d0.resolve(successResp({ workspaceId: 'ws_stale', region: 'global' }, { region: 'global', credentialId: 'cred_stale' }, true));
      await pOld;
      await flush(1);
      expect(ve.online[spec.cfgField]).toMatchObject({ workspaceId: 'ws_new', region: 'cn' });
      expect(ve.online[spec.bindField]).toMatchObject({ credentialId: 'cred_new', region: 'cn' });
      expect(ve.onlineDetect[spec.id].available).toBe(true);
      expect(ve.onlineDetect[spec.id].code).toBe('configured');
      expect(ve.onlineDetectPending[spec.id]).toBe(false);
      expect(sb._renderCalls).toBe(renderAfterNew);
    }
  });

  test('批量检测启动使旧单引擎请求失效（含未实现引擎版本递增）；旧响应不写状态', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;
    ve.onlineDetectReq['disabled-online'] = 5;

    const pOldQwen = sb.voiceEngineDetectOnlineEngine('aliyun-qwen');
    const dOld = sb._callsOf('aliyun-qwen')[0];

    const pBatch = sb.voiceEngineDetectAllOnline();
    // 批量启动递增全部在线引擎请求版本（含 implemented===false）
    expect(ve.onlineDetectReq['disabled-online']).toBe(6);
    expect(ve.onlineDetecting).toBe(true);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(true);
    const calls = {
      qwen: sb._callsOf('aliyun-qwen').length,
      minimax: sb._callsOf('aliyun-minimax').length,
      deepseek: sb._callsOf('deepseek').length
    };
    expect(calls).toEqual({ qwen: 2, minimax: 1, deepseek: 1 });

    const renderBefore = sb._renderCalls;
    dOld.resolve(successResp({ workspaceId: 'ws_stale_single' }, { credentialId: 'cred_stale' }, true));
    await pOldQwen;
    await flush(1);
    expect(ve.online.qwenConfig).toBeUndefined();
    expect(ve.online.qwenBinding).toBeUndefined();
    expect(ve.onlineDetect['aliyun-qwen']).toBeUndefined();
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(true);
    expect(ve.onlineDetecting).toBe(true);
    expect(sb._renderCalls).toBe(renderBefore);

    // 新批量响应正常提交
    const dQwenNew = sb._callsOf('aliyun-qwen')[1];
    const dMinimax = sb._callsOf('aliyun-minimax')[0];
    const dDeepseek = sb._callsOf('deepseek')[0];
    dQwenNew.resolve(successResp({ workspaceId: 'ws_batch' }, { credentialId: 'cred_batch' }, true));
    dMinimax.resolve({ ok: false, error: { message: 'minimax fail' } });
    dDeepseek.resolve(successResp({ modelId: 'ds-batch' }, { credentialId: 'cred_ds' }, true));
    await pBatch;
    await flush(1);
    expect(ve.onlineDetect.qwenConfig).toBeUndefined();
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_batch' });
    expect(ve.online.qwenBinding).toMatchObject({ credentialId: 'cred_batch' });
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(true);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'ds-batch' });
    expect(ve.onlineDetect['aliyun-minimax'].code).toBe('detect-failed');
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    expect(ve.onlineDetectPending['aliyun-minimax']).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.onlineDetecting).toBe(false);
  });

  test('批量检测进行中启动单引擎：批量旧响应失效，单引擎最新响应提交', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;

    const pBatch = sb.voiceEngineDetectAllOnline();
    const dQwenBatch = sb._callsOf('aliyun-qwen')[0];
    const dMinimax = sb._callsOf('aliyun-minimax')[0];
    const dDeepseek = sb._callsOf('deepseek')[0];

    // 批量进行中，手动单引擎发起新请求
    const pSingle = sb.voiceEngineDetectOnlineEngine('aliyun-qwen');
    const dQwenSingle = sb._callsOf('aliyun-qwen')[1];
    expect(ve.onlineDetectReq['aliyun-qwen']).toBeGreaterThan(1);

    // 批量旧响应返回：不得覆盖/清除 pending/触发 UI
    const renderBefore = sb._renderCalls;
    dQwenBatch.resolve(successResp({ workspaceId: 'ws_batch_old' }, { credentialId: 'cred_batch_old' }, true));
    await flush(1);
    expect(ve.online.qwenConfig).toBeUndefined();
    expect(ve.online.qwenBinding).toBeUndefined();
    expect(ve.onlineDetect['aliyun-qwen']).toBeUndefined();
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(true);
    expect(sb._renderCalls).toBe(renderBefore);

    // 单引擎最新响应提交
    dQwenSingle.resolve(successResp({ workspaceId: 'ws_single_new' }, { credentialId: 'cred_single_new' }, true));
    await pSingle;
    await flush(1);
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_single_new' });
    expect(ve.online.qwenBinding).toMatchObject({ credentialId: 'cred_single_new' });
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(true);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    const renderAfterSingle = sb._renderCalls;

    // 批量其余响应完成，不覆盖单引擎状态
    dMinimax.resolve(successResp({}, { credentialId: 'cred_minimax' }, true));
    dDeepseek.resolve(successResp({ modelId: 'ds' }, { credentialId: 'cred_ds' }, true));
    await pBatch;
    await flush(1);
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_single_new' });
    expect(ve.online.qwenBinding).toMatchObject({ credentialId: 'cred_single_new' });
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(true);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    expect(ve.onlineDetecting).toBe(false);
    // 批量完成自身有渲染，但不得把 qwen 回退为批量旧值
    expect(sb._renderCalls).toBeGreaterThanOrEqual(renderAfterSingle);
  });

  test('保存触发重检交错：旧检测成功响应不覆盖保存后的新配置/绑定/检测状态', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;

    const pOld = sb.voiceEngineDetectOnlineEngine('deepseek');
    const dOld = sb._callsOf('deepseek')[0];

    // 保存触发 _veMarkOnlineDetectStale + 新的单引擎检测
    sb.voiceOnlineGenericSaveConfig('deepseek');
    await flush(2);
    expect(sb._callsOf('deepseek').length).toBe(2);
    const dNew = sb._callsOf('deepseek')[1];
    expect(ve.onlineDetectPending.deepseek).toBe(true);

    dNew.resolve(successResp({ modelId: 'saved-new' }, { credentialId: 'cred_saved' }, true));
    await flush(2);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'saved-new' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_saved' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    const renderAfterNew = sb._renderCalls;

    dOld.resolve(successResp({ modelId: 'stale-before-save' }, { credentialId: 'cred_stale' }, true));
    await pOld;
    await flush(1);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'saved-new' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_saved' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(sb._renderCalls).toBe(renderAfterNew);
  });

  test('凭据刷新重检交错：刷新前旧响应失效，刷新后的新检测结果提交', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;

    const pOld = sb.voiceEngineDetectOnlineEngine('deepseek');
    const dOld = sb._callsOf('deepseek')[0];

    sb._aiCredRefreshOnlineVoice();
    expect(sb._callsOf('aliyun-qwen').length).toBe(1);
    expect(sb._callsOf('aliyun-minimax').length).toBe(1);
    expect(sb._callsOf('deepseek').length).toBe(2);
    expect(ve.onlineDetecting).toBe(true);
    const dNew = sb._callsOf('deepseek')[1];
    expect(ve.onlineDetectPending.deepseek).toBe(true);

    const renderBefore = sb._renderCalls;
    dOld.resolve(successResp({ modelId: 'stale-refresh' }, { credentialId: 'cred_stale' }, true));
    await pOld;
    await flush(1);
    expect(ve.online.providerConfigs).toBeUndefined();
    expect(ve.online.providerBindings).toBeUndefined();
    expect(ve.onlineDetect.deepseek).toBeUndefined();
    expect(ve.onlineDetectPending.deepseek).toBe(true);
    expect(sb._renderCalls).toBe(renderBefore);

    dNew.resolve(successResp({ modelId: 'refreshed' }, { credentialId: 'cred_refreshed' }, true));
    sb._callsOf('aliyun-qwen')[0].resolve(successResp({ workspaceId: 'ws_refresh' }, { credentialId: 'cred_q' }, true));
    sb._callsOf('aliyun-minimax')[0].resolve(successResp({ region: 'cn' }, { credentialId: 'cred_m' }, true));
    await flush(4);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'refreshed' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_refreshed' });
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_refresh' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
  });

  test('凭据刷新发生在批量检测中：不破坏 onlineRedetectPending，旧批量响应失效并排队重检成功', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;

    const pBatch1 = sb.voiceEngineDetectAllOnline();
    expect(ve.onlineDetecting).toBe(true);
    const oldBatch = {
      qwen: sb._callsOf('aliyun-qwen')[0],
      minimax: sb._callsOf('aliyun-minimax')[0],
      deepseek: sb._callsOf('deepseek')[0]
    };

    sb._aiCredRefreshOnlineVoice();
    expect(ve.onlineRedetectPending).toBe(true);
    expect(ve.onlineDetecting).toBe(true);
    expect(sb._callsOf('aliyun-qwen').length).toBe(1);

    let batch1Settled = false;
    pBatch1.then(function () { batch1Settled = true; }, function () { batch1Settled = true; });

    // 旧批量响应返回：均已过期，不得写 config/binding/detect
    oldBatch.qwen.resolve(successResp({ workspaceId: 'ws_batch_stale' }, { credentialId: 'cred_batch_stale' }, true));
    oldBatch.minimax.resolve(successResp({ region: 'cn' }, { credentialId: 'cred_m_stale' }, true));
    oldBatch.deepseek.resolve(successResp({ modelId: 'batch-stale' }, { credentialId: 'cred_ds_stale' }, true));
    await flush(4);

    // 批量结束后因 onlineRedetectPending 自动再次启动批量
    // IA-06：旧 Promise 必须等自动重检的整条批次链完成，第二轮 pending 时不得提前 resolve
    expect(batch1Settled).toBe(false);
    expect(sb._callsOf('aliyun-qwen').length).toBe(2);
    expect(sb._callsOf('aliyun-minimax').length).toBe(2);
    expect(sb._callsOf('deepseek').length).toBe(2);
    expect(ve.onlineRedetectPending).toBe(false);
    expect(ve.onlineDetecting).toBe(true);
    expect(ve.online.qwenConfig).toBeUndefined();
    expect(ve.online.providerConfigs).toBeUndefined();
    expect(ve.onlineDetectPending.deepseek).toBe(true);

    // 第二次批量最新响应提交
    sb._callsOf('aliyun-qwen')[1].resolve(successResp({ workspaceId: 'ws_refresh2' }, { credentialId: 'cred_q2' }, true));
    sb._callsOf('aliyun-minimax')[1].resolve(successResp({ region: 'cn' }, { credentialId: 'cred_m2' }, true));
    sb._callsOf('deepseek')[1].resolve(successResp({ modelId: 'fresh2' }, { credentialId: 'cred_ds2' }, true));
    await pBatch1;
    await flush(2);
    expect(batch1Settled).toBe(true);
    expect(ve.onlineDetecting).toBe(false);
    expect(ve.onlineRedetectPending).toBe(false);
    expect(ve.online.qwenConfig).toMatchObject({ workspaceId: 'ws_refresh2' });
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'fresh2' });
    expect(ve.onlineDetectPending['aliyun-qwen']).toBe(false);
    expect(ve.onlineDetectPending['aliyun-minimax']).toBe(false);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(ve.onlineDetect['aliyun-qwen'].available).toBe(true);
    expect(ve.onlineDetect.deepseek.available).toBe(true);
  });

  test('多个连续请求乱序返回：仅最新请求版本可以提交', async function () {
    const sb = makeRaceSandbox();
    const ve = sb.ve;
    const ps = [
      sb.voiceEngineDetectOnlineEngine('deepseek'),
      sb.voiceEngineDetectOnlineEngine('deepseek'),
      sb.voiceEngineDetectOnlineEngine('deepseek'),
      sb.voiceEngineDetectOnlineEngine('deepseek')
    ];
    const ds = sb._callsOf('deepseek');
    expect(ds.length).toBe(4);
    let renderBefore = sb._renderCalls;

    ds[2].resolve(successResp({ modelId: 'third' }, { credentialId: 'cred_third' }, true));
    await ps[2];
    await flush(1);
    expect(ve.online.providerConfigs).toBeUndefined();
    expect(ve.onlineDetectPending.deepseek).toBe(true);
    expect(sb._renderCalls).toBe(renderBefore);

    ds[0].resolve(successResp({ modelId: 'first' }, { credentialId: 'cred_first' }, true));
    await ps[0];
    await flush(1);
    expect(ve.online.providerConfigs).toBeUndefined();
    expect(ve.onlineDetectPending.deepseek).toBe(true);
    expect(sb._renderCalls).toBe(renderBefore);

    ds[3].resolve(successResp({ modelId: 'latest' }, { credentialId: 'cred_latest' }, true));
    await ps[3];
    await flush(1);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'latest' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_latest' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(sb._renderCalls).toBe(renderBefore + 1);
    const renderAfterLatest = sb._renderCalls;

    ds[1].resolve(successResp({ modelId: 'second' }, { credentialId: 'cred_second' }, true));
    await ps[1];
    await flush(1);
    expect(ve.online.providerConfigs.deepseek).toMatchObject({ modelId: 'latest' });
    expect(ve.online.providerBindings.deepseek).toMatchObject({ credentialId: 'cred_latest' });
    expect(ve.onlineDetect.deepseek.available).toBe(true);
    expect(ve.onlineDetectPending.deepseek).toBe(false);
    expect(sb._renderCalls).toBe(renderAfterLatest);
  });
});
