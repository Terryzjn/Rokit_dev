// Rokit · 阶段 7 统计授权与客户端版本 · 桌面端单元测试
//
// 任务 ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001 §十（Rokit 部分）。
//
// 覆盖：
//   · 授权默认关闭（不授权 ⇒ 不采集）
//   · 授权开启 / 关闭（含服务端不可达时的本地降级）
//   · ★ 未授权用户标签**不会上传**（Main 直接拒绝，不发请求）
//   · 上报失败**不**显示为成功
//   · 客户端版本查询
//   · ★ Renderer 不接触 Token
//   · 隐私边界（只上传白名单字段）

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(__dirname, '..');

const consentMod = require('../electron/stat-consent.js');
const tagStatsMod = require('../electron/tag-stats.js');
const { registerStage7Ipc } = require('../electron/stage7-ipc.js');

// ---------- 替身 ----------

/** 内存版 Store（只需 settings_kv 相关 API）。 */
function makeFakeStore() {
  const kv = new Map();
  return {
    getSettingKv(k) { return kv.has(k) ? kv.get(k) : null; },
    upsertSettingKv(k, v) { kv.set(k, String(v)); },
    __kv: kv
  };
}

/** 账号会话替身。 */
function makeFakeSession(opts) {
  const o = opts || {};
  return {
    __calls: [],
    getStatusView() {
      return { status: 'signed-in', account: { id: '1001', email: 'a@example.test' } };
    },
    async authenticatedRequest(p, opts2) {
      this.__calls.push({ path: p, method: (opts2 && opts2.method) || 'GET', body: opts2 && opts2.body });
      const handler = this.onRequest || o.onRequest;
      if (handler) {
        const r = await handler(p, opts2, this);
        if (r) return r;
      }
      return { ok: true, code: 'OK', kind: '', message: '', status: 200, data: {} };
    }
  };
}

/** 假 IPC 主进程。 */
function makeFakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    async invoke(channel, payload) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error('未注册的 IPC 通道: ' + channel);
      return fn({}, payload);
    }
  };
}

// ---------- 夹具 ----------

let store;
let session;
let ipcMain;

beforeEach(() => {
  store = makeFakeStore();
  session = makeFakeSession();
  ipcMain = makeFakeIpcMain();

  consentMod.setStore(store);
  consentMod.setLogger({ info() {}, warn() {}, error() {} });
  consentMod.setSession(session);
  tagStatsMod.setLogger({ info() {}, warn() {}, error() {} });
  tagStatsMod.setSession(session);

  // 重置内存态（每个用例都从「默认未授权」开始）
  consentMod._resetState();

  registerStage7Ipc(ipcMain, { consent: consentMod, tagStats: tagStatsMod });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// =====================================================================
// 一、授权默认关闭
// =====================================================================

describe('阶段7 · 统计授权', () => {
  it('T1 · ★ 默认**未授权**（无记录即拒绝）', () => {
    const c = consentMod.getConsent();
    expect(c.analyticsEnabled).toBe(false);
    expect(c.tagStatsEnabled).toBe(false);
    expect(consentMod.isTagStatsEnabled()).toBe(false);
    expect(consentMod.isAnalyticsEnabled()).toBe(false);
  });

  it('T2 · 授权状态持久化到本地（重启后仍在）', async () => {
    session.onRequest = async () => ({
      ok: true, code: 'OK', data: {
        analyticsEnabled: true, tagStatsEnabled: true, consentedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: true });
    // 模拟重启：清掉内存态，只从本地恢复
    consentMod.setStore(store);
    const restored = consentMod.restoreConsent();
    expect(restored.analyticsEnabled).toBe(true);
    expect(restored.tagStatsEnabled).toBe(true);
  });

  it('T3 · 开启授权时请求发给服务端', async () => {
    session.onRequest = async () => ({
      ok: true, code: 'OK', data: { analyticsEnabled: true, tagStatsEnabled: true, consentedAt: '2026-01-01T00:00:00.000Z' },
    });
    const r = await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: true });
    expect(r.ok).toBe(true);
    expect(r.synced).toBe(true);
    expect(session.__calls.length).toBe(1);
    expect(session.__calls[0].path).toBe('/account/consents');
    expect(session.__calls[0].method).toBe('PUT');
  });

  it('T4 · ★ 标签统计开关必须蕴含于总开关（关总开关 ⇒ 标签也关）', async () => {
    session.onRequest = async (p, o) => ({
      ok: true, code: 'OK',
      data: {
        analyticsEnabled: !!o.body.analyticsEnabled,
        tagStatsEnabled: o.body.analyticsEnabled ? !!o.body.tagStatsEnabled : false,
        consentedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: true });
    expect(consentMod.isTagStatsEnabled()).toBe(true);

    await consentMod.updateConsent({ analyticsEnabled: false, tagStatsEnabled: true });
    expect(consentMod.isAnalyticsEnabled()).toBe(false);
    expect(consentMod.isTagStatsEnabled()).toBe(false);
  });

  it('T5 · 服务端不可达 ⇒ 本地仍可保存并回报未同步', async () => {
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline' });
    const r = await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: false });
    expect(r.ok).toBe(true);
    expect(r.synced).toBe(false);
    expect(r.state.analyticsEnabled).toBe(true);
  });

  it('T6 · IPC：查询授权状态', async () => {
    const r = await ipcMain.invoke('stat:consent-get');
    expect(r.ok).toBe(true);
    expect(r.state).toHaveProperty('tagStatsEnabled');
  });

  it('T7 · IPC：设置授权走服务端', async () => {
    session.onRequest = async () => ({
      ok: true, code: 'OK', data: { analyticsEnabled: true, tagStatsEnabled: false, consentedAt: null },
    });
    const r = await ipcMain.invoke('stat:consent-set', { analyticsEnabled: true, tagStatsEnabled: false });
    expect(r.ok).toBe(true);
    expect(session.__calls.some(c => c.path === '/account/consents' && c.method === 'PUT')).toBe(true);
  });
});

// =====================================================================
// 二、标签统计：未授权不上传
// =====================================================================

describe('阶段7 · 标签统计上传', () => {
  it('T8 · ★ 未授权 ⇒ 根本不发任何请求', async () => {
    const r = await tagStatsMod.uploadTagEvents([{ tagName: '标签', platform: 'github' }]);
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe('not-authorized');
    expect(session.__calls.length).toBe(0);   // ★ 一个请求都没发
  });

  it('T9 · ★ 未授权时 recordTagUse 也直接跳过', async () => {
    const r = await tagStatsMod.recordTagUse('标签', 'github');
    expect(r.skipped).toBe(true);
    expect(session.__calls.length).toBe(0);
  });

  it('T10 · 授权后正常上传', async () => {
    // ★ 按路径分别响应：授权接口返回授权状态，标签接口返回接收结果
    session.onRequest = async (p) => {
      if (p === '/account/consents') {
        return {
          ok: true, code: 'OK',
          data: { analyticsEnabled: true, tagStatsEnabled: true, consentedAt: '2026-01-01T00:00:00.000Z' },
        };
      }
      return { ok: true, code: 'OK', data: { accepted: 1, duplicates: 0 } };
    };
    await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: true });
    session.__calls.length = 0;

    const r = await tagStatsMod.uploadTagEvents([{ tagName: '功能建议', platform: 'github' }]);
    expect(r.ok).toBe(true);
    expect(r.accepted).toBe(1);
    expect(session.__calls.length).toBe(1);
    expect(session.__calls[0].path).toBe('/stats/tag-events');
  });

  it('T11 · ★ 上报失败**不**显示为成功', async () => {
    session.onRequest = async (p) => {
      if (p === '/account/consents') {
        return {
          ok: true, code: 'OK',
          data: { analyticsEnabled: true, tagStatsEnabled: true, consentedAt: '2026-01-01T00:00:00.000Z' },
        };
      }
      return { ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline' };
    };
    await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: true });

    const r = await tagStatsMod.uploadTagEvents([{ tagName: 'x', platform: 'github' }]);
    expect(r.ok).toBe(false);
    expect(r.accepted).toBe(0);
    expect(r.message).toBeTruthy();
  });

  it('T12 · ★ 上报体只含白名单字段（作品内容被丢弃）', async () => {
    session.onRequest = async (p) => {
      if (p === '/account/consents') {
        return {
          ok: true, code: 'OK',
          data: { analyticsEnabled: true, tagStatsEnabled: true, consentedAt: '2026-01-01T00:00:00.000Z' },
        };
      }
      return { ok: true, code: 'OK', data: { accepted: 1, duplicates: 0 } };
    };
    await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: true });
    session.__calls.length = 0;

    await tagStatsMod.uploadTagEvents([{
      tagName: '隐私标签',
      platform: 'github',
      title: '作品标题不该上传',
      body: '作品正文不该上传',
      url: 'https://example.test/x',
      filePath: 'C:/Users/me/videos/a.mp4',
      appSecret: 'secret',
      cookie: 'c=1',
      token: 'ghp_xxx',
    }]);

    const sent = session.__calls[0].body;
    expect(sent.events).toHaveLength(1);
    const ev = sent.events[0];
    expect(Object.keys(ev).sort()).toEqual(['eventId', 'occurredAt', 'platform', 'tagName']);
    const s = JSON.stringify(sent);
    expect(s).not.toContain('作品标题');
    expect(s).not.toContain('secret');
    expect(s).not.toContain('ghp_xxx');
  });

  it('T13 · 上报体不含 userId（用户 ID 由服务端从会话确定）', async () => {
    session.onRequest = async (p) => {
      if (p === '/account/consents') {
        return {
          ok: true, code: 'OK',
          data: { analyticsEnabled: true, tagStatsEnabled: true, consentedAt: '2026-01-01T00:00:00.000Z' },
        };
      }
      return { ok: true, code: 'OK', data: { accepted: 1, duplicates: 0 } };
    };
    await consentMod.updateConsent({ analyticsEnabled: true, tagStatsEnabled: true });
    session.__calls.length = 0;
    await tagStatsMod.uploadTagEvents([{ tagName: 'x', platform: 'github' }]);
    expect(JSON.stringify(session.__calls[0].body)).not.toContain('userId');
  });

  it('T14 · 事件 ID 唯一（两次记录不同 ID）', () => {
    const a = tagStatsMod.newEventId();
    const b = tagStatsMod.newEventId();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(/^[A-Za-z0-9_-]+$/.test(a)).toBe(true);
  });

  it('T15 · IPC：记录标签使用（未授权时跳过）', async () => {
    const r = await ipcMain.invoke('stat:tag-record', { tagName: 'x', platform: 'github' });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
    expect(session.__calls.length).toBe(0);
  });
});

// =====================================================================
// 三、客户端版本
// =====================================================================

describe('阶段7 · 客户端版本查询', () => {
  it('T16 · 查询最新版本走阶段 3 的会话认证请求', async () => {
    session.onRequest = async () => ({
      ok: true, code: 'OK',
      data: { latest: { version: '1.33.0', channel: 'stable', notes: '更新说明', mandatory: true, publishedAt: null } },
    });
    const r = await consentMod.fetchLatestVersion('stable');
    expect(r.ok).toBe(true);
    expect(r.latest.version).toBe('1.33.0');
    expect(r.latest.mandatory).toBe(true);
    expect(session.__calls[0].path).toContain('/client-versions/latest');
  });

  it('T17 · 查询失败如实回报', async () => {
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline' });
    const r = await consentMod.fetchLatestVersion('stable');
    expect(r.ok).toBe(false);
    expect(r.latest).toBe(null);
  });

  it('T18 · IPC：查询最新版本', async () => {
    session.onRequest = async () => ({
      ok: true, code: 'OK',
      data: { latest: { version: '2.0.0', channel: 'stable', notes: '', mandatory: false, publishedAt: null } },
    });
    const r = await ipcMain.invoke('version:latest', { channel: 'stable' });
    expect(r.ok).toBe(true);
    expect(r.latest.version).toBe('2.0.0');
  });
});

// =====================================================================
// 四、静态守卫
// =====================================================================

describe('阶段7 · 架构与隐私守卫', () => {
  it('T19 · ★ 阶段 7 模块不直接 require("electron")', () => {
    for (const f of ['stat-consent.js', 'tag-stats.js', 'stage7-ipc.js']) {
      const src = fs.readFileSync(path.join(ROOT, 'electron', f), 'utf8');
      expect(src).not.toContain("require('electron')");
    }
  });

  it('T20 · ★ 阶段 7 模块复用阶段 3 的 account-session（不新建 Token 机制）', () => {
    const consent = fs.readFileSync(path.join(ROOT, 'electron', 'stat-consent.js'), 'utf8');
    expect(consent).toContain("require('./account-session')");
    expect(consent).toContain('session().authenticatedRequest');
    // ★ 不直接读凭据存储
    expect(consent).not.toContain('account-credential-store');
    expect(consent).not.toContain('accessToken');
  });

  it('T21 · ★ preload 只暴露受约束通道，无 Token 读取能力', () => {
    const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    const block = preload.slice(preload.indexOf('statConsentGet:'), preload.indexOf('clientVersionLatest:'));
    expect(block).not.toMatch(/accessToken/i);
    expect(block).not.toMatch(/refreshToken/i);
    expect(block).not.toMatch(/password/i);
    // 通道清单
    for (const ch of ['stat:consent-get', 'stat:consent-set', 'stat:tag-record', 'version:latest']) {
      expect(preload.includes(ch)).toBe(true);
    }
  });

  it('T22 · ★ 阶段 7 不上传作品内容 / 第三方凭据（源码级检查）', () => {
    const tagStats = fs.readFileSync(path.join(ROOT, 'electron', 'tag-stats.js'), 'utf8');
    // buildTagEvent 只挑 4 个字段
    const build = tagStats.slice(tagStats.indexOf('function buildTagEvent'), tagStats.indexOf('/**\n * 上报一批标签使用事件'));
    expect(build).toContain('eventId');
    expect(build).toContain('tagName');
    expect(build).toContain('platform');
    expect(build).toContain('occurredAt');
    // ★ 不得出现作品内容 / 凭据字段
    for (const bad of ['title', 'body', 'filePath', 'appSecret', 'cookie', 'token']) {
      expect(build).not.toMatch(new RegExp('\\b' + bad + '\\s*:'));
    }
  });

  it('T23 · ★ 设置页分区含明确的告知文案与授权开关', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(html).toContain('cfg-sec-stats');
    expect(html).toContain('id="statAnalyticsToggle"');
    expect(html).toContain('id="statTagToggle"');
    expect(html).toContain('id="statVersionBtn"');
    // ★ 明确告知「不会上传什么」
    expect(html).toContain('作品标题');
    expect(html).toContain('默认全部关闭');
    // 脚本引用
    expect(html).toContain('renderer-utils/settings-stats-panel.js');
  });

  it('T24 · ★ 设置页面板不用 innerHTML（防 XSS）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'settings-stats-panel.js'), 'utf8');
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/insertAdjacentHTML/);
    expect(src).toContain('textContent');
  });

  it('T25 · ★ 阶段 7 不引入自动更新 / 下载执行', () => {
    const consent = fs.readFileSync(path.join(ROOT, 'electron', 'stat-consent.js'), 'utf8');
    // ★ 只查版本信息，不下载、不执行
    expect(consent).not.toContain('download');
    expect(consent).not.toContain('autoUpdater');
    expect(consent).not.toContain('execFile');
    expect(consent).not.toContain('spawn');
  });
});
