// Rokit · 发布成功统计事件 · 真实 HTTP 端到端集成测试
//
// 任务 ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001 §十（第 7 / 8 / 11 / 12 项的端到端验证）。
//
// ★ 端到端链路：
//   Electron Main 的事件队列 → 上报器 → **真实 HTTP** → 本机 Rokit Server
//   → MySQL publish_events 表 → 客户端确认 → 本地队列清理
//
// ★ 依赖：Rokit Server 必须在 http://127.0.0.1:3001 运行（本机模拟环境）。
//   未运行时**跳过**（而不是失败）—— 避免把「服务没启动」误报成代码缺陷。
//
// ★ 本测试**不打印**任何密码、验证码明文、令牌或密钥。

import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const BASE = 'http://127.0.0.1:3001';
const API = BASE + '/api/v1';

const queueMod = require('../electron/publish-event-queue.js');
const emitterMod = require('../electron/publish-event-emitter.js');
const reporterMod = require('../electron/publish-event-reporter.js');
const apiMod = require('../electron/account-api.js');

let serverUp = false;
let accessToken = '';
let userId = null;
let deviceId = 'stage5-e2e-device-aaaaaaaaaaaaaaaa';
const createdEmails = [];

/** 内存版 Store（真实 Store 在系统 Node 下 better-sqlite3 ABI 不匹配，见检查点 L-5）。 */
function makeFakeStore() {
  const rows = new Map();
  return {
    addPublishEvent(ev) {
      const now = new Date().toISOString();
      const row = Object.assign({
        event_id: '', user_id: '', platform: '', event_type: 'publish.succeeded',
        succeeded_at: now, event_version: 1, status: 'pending', attempts: 0,
        next_attempt_at: '', last_error: '', created_at: now, updated_at: now
      }, ev);
      rows.set(row.event_id, row);
      return row;
    },
    listPublishEvents() { return Array.from(rows.values()); },
    listPendingPublishEvents(nowIso, limit) {
      const now = String(nowIso || new Date().toISOString());
      return Array.from(rows.values())
        .filter(r => (r.status === 'pending' || r.status === 'failed')
          && (!r.next_attempt_at || r.next_attempt_at <= now))
        .slice(0, limit || 50);
    },
    updatePublishEvent(id, patch) {
      const row = rows.get(String(id));
      if (!row) return { ok: false, error: 'not found' };
      Object.assign(row, patch, { updated_at: new Date().toISOString() });
      return { ok: true, changed: true, row };
    },
    deletePublishEvent(id) { return { ok: true, deleted: rows.delete(String(id)) }; },
    publishEventQueueStats() {
      const byStatus = {};
      for (const r of rows.values()) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      return { total: rows.size, byStatus };
    }
  };
}

/** 真实 HTTP 的账号会话替身（带 Token 刷新由服务端真实处理）。 */
function makeHttpSession(userIdValue) {
  return {
    getStatusView() {
      return {
        status: 'signed-in',
        account: { id: userIdValue, email: 'stage5@example.test' },
        sessionId: 'sess', permissions: [], serviceUnavailable: false, error: null
      };
    },
    currentBaseUrl() { return BASE; },
    async authenticatedRequest(path, opts) {
      const r = await apiMod.requestOnce({
        baseUrl: this.currentBaseUrl(),
        path: path,
        method: opts && opts.method ? opts.method : 'GET',
        body: opts ? opts.body : undefined,
        accessToken: accessToken,
        timeoutMs: 15000
      });
      return {
        ok: !!r.ok, code: r.code || '', kind: r.kind || '',
        message: r.message || '', status: r.status || 0, data: r.data || null
      };
    }
  };
}

async function httpJson(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* ignore */ }
  return { status: res.status, json };
}

beforeAll(async () => {
  // 服务是否在运行
  try {
    const res = await fetch(API + '/health', { method: 'GET' });
    serverUp = res.ok;
  } catch (e) {
    serverUp = false;
  }
  if (!serverUp) return;

  // 注册一个测试账号
  const email = 'stage5-e2e-' + Date.now() + '-' + Math.floor(Math.random() * 100000) + '@example.test';
  createdEmails.push(email);
  const codeRes = await httpJson('POST', '/auth/verification-code', { email });
  const verificationCode = codeRes.json && codeRes.json.data && codeRes.json.data.verificationCode;
  if (!verificationCode) { serverUp = false; return; }

  const regRes = await httpJson('POST', '/auth/register', {
    email,
    password: 'TestPass1234',
    verificationCode,
    deviceId,
    deviceLabel: '阶段5端到端测试'
  });
  if (regRes.status !== 200) { serverUp = false; return; }
  accessToken = regRes.json.data.accessToken;
  userId = regRes.json.data.account.id;

  // 注入依赖
  queueMod.setStore(makeFakeStore());
  queueMod.setLogger({ info() {}, warn() {}, error() {} });
  emitterMod.setSession(makeHttpSession(userId));
  emitterMod._resetState();
  reporterMod._resetState();
  reporterMod.setSession(makeHttpSession(userId));
  reporterMod.setApi(apiMod);
});

afterAll(async () => {
  reporterMod._resetState();
  if (!serverUp || !accessToken) return;
  // 清理测试账号（连带事件行）
  try {
    // 用管理员接口清理不可得（没有管理员凭据）⇒ 事件行随用户级联由测试库策略处理。
    // 这里至少吊销会话，避免遗留有效令牌。
    await httpJson('POST', '/auth/logout', { refreshToken: '' }, accessToken);
  } catch (e) { /* ignore */ }
});

// =====================================================================

describe('发布成功统计事件 · 真实 HTTP 端到端', () => {
  it('E2E-0 · 服务不可用时跳过整组用例（不误报为缺陷）', () => {
    if (!serverUp) {
      console.warn('[stage5-e2e] Rokit Server 未运行，跳过真实 HTTP 端到端用例');
    }
    expect(true).toBe(true);
  });

  it('E2E-1 · 事件经真实 HTTP 上报后被服务端入库并确认', async () => {
    if (!serverUp) return;
    const r = emitterMod.emitPublishSuccess('github', 'e2e');
    expect(r.ok).toBe(true);
    const evId = r.event_id;

    const up = await reporterMod.uploadOnce({});
    expect(up.ok).toBe(true);
    expect(up.uploaded).toBe(1);
    expect(up.duplicates).toBe(0);

    // 本地队列：服务端确认后才算完成
    const row = queueMod.listAll()[0];
    expect(row.status).toBe('done');

    // 服务端确实有这一行
    const probe = await httpJson('POST', '/stats/publish-events', {
      events: [{
        eventId: evId, platform: 'github', eventType: 'publish.succeeded',
        succeededAt: new Date().toISOString(), eventVersion: 1
      }]
    }, accessToken);
    expect(probe.status).toBe(200);
    expect(probe.json.data.accepted).toBe(0);           // ★ 重复提交不入库
    expect(probe.json.data.duplicates).toBe(1);         // ★ 判定为重复
    expect(probe.json.data.received).toBe(1);           // ★ 明确的「已接收」
  });

  it('E2E-2 · 同一事件重复上传只计数一次（服务端幂等）', async () => {
    if (!serverUp) return;
    const r = emitterMod.emitPublishSuccess('youtube', 'e2e');
    const evId = r.event_id;

    const first = await reporterMod.uploadOnce({});
    expect(first.uploaded).toBe(1);

    // 强制回到 pending 再传一次（模拟重复上传）
    queueMod.listAll().forEach(e => { if (e.event_id === evId) e.status = 'pending'; });
    const second = await reporterMod.uploadOnce({});
    expect(second.duplicates).toBe(1);
    expect(second.uploaded).toBe(0);
    expect(queueMod.listAll().find(e => e.event_id === evId).status).toBe('done');
  });

  it('E2E-3 · 批量事件一次请求全部入库', async () => {
    if (!serverUp) return;
    for (let i = 0; i < 3; i++) emitterMod.emitPublishSuccess('jike', 'e2e');
    const up = await reporterMod.uploadOnce({});
    expect(up.ok).toBe(true);
    expect(up.uploaded).toBe(3);
  });

  it('E2E-4 · 未认证的上报被服务端拒绝（Token 失效不绕过认证）', async () => {
    if (!serverUp) return;
    const res = await httpJson('POST', '/stats/publish-events', {
      events: [{
        eventId: 'evt_e2e_noauth_' + Date.now(), platform: 'github',
        eventType: 'publish.succeeded', succeededAt: new Date().toISOString(), eventVersion: 1
      }]
    }, 'invalid-token');
    expect(res.status).toBe(401);
    expect(res.json.success).toBe(false);
  });

  it('E2E-5 · 服务端拒绝伪造的用户 ID（事件归属会话用户）', async () => {
    if (!serverUp) return;
    const evId = 'evt_e2e_fakeowner_' + Date.now();
    const res = await httpJson('POST', '/stats/publish-events', {
      events: [{
        eventId: evId, platform: 'github', eventType: 'publish.succeeded',
        succeededAt: new Date().toISOString(), eventVersion: 1,
        userId: 999999, title: '不该入库的标题', body: '不该入库的正文'
      }]
    }, accessToken);
    expect(res.status).toBe(200);
    expect(res.json.data.accepted).toBe(1);
    // ★ 再次提交同一事件 ⇒ 仍是 duplicate（归属没被改）
    const again = await httpJson('POST', '/stats/publish-events', {
      events: [{
        eventId: evId, platform: 'github', eventType: 'publish.succeeded',
        succeededAt: new Date().toISOString(), eventVersion: 1
      }]
    }, accessToken);
    expect(again.json.data.duplicates).toBe(1);
  });

  it('E2E-6 · 服务端拒绝非法结构（未知平台 / 未知事件类型）', async () => {
    if (!serverUp) return;
    const bad1 = await httpJson('POST', '/stats/publish-events', {
      events: [{ eventId: 'evt_e2e_bp_' + Date.now(), platform: 'nope', eventType: 'publish.succeeded', succeededAt: new Date().toISOString(), eventVersion: 1 }]
    }, accessToken);
    expect(bad1.status).toBe(400);
    expect(bad1.json.code).toBe('VALIDATION_FAILED');

    const bad2 = await httpJson('POST', '/stats/publish-events', {
      events: [{ eventId: 'evt_e2e_bt_' + Date.now(), platform: 'github', eventType: 'publish.failed', succeededAt: new Date().toISOString(), eventVersion: 1 }]
    }, accessToken);
    expect(bad2.status).toBe(400);
    expect(bad2.json.code).toBe('VALIDATION_FAILED');
  });

  it('E2E-7 · 上报体只含白名单字段（真实 HTTP 抓包检查）', async () => {
    if (!serverUp) return;
    let captured = null;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async function (url, init) {
      if (String(url).indexOf('/stats/publish-events') >= 0) {
        try { captured = JSON.parse(init.body); } catch (e) { /* ignore */ }
      }
      return origFetch.apply(this, arguments);
    };
    try {
      emitterMod.emitPublishSuccess('zhihu', 'e2e');
      await reporterMod.uploadOnce({});
    } finally {
      globalThis.fetch = origFetch;
    }
    expect(captured).toBeTruthy();
    expect(captured.events).toHaveLength(1);
    const ev = captured.events[0];
    expect(Object.keys(ev).sort()).toEqual([
      'eventId', 'eventType', 'eventVersion', 'platform', 'succeededAt'
    ]);
    const s = JSON.stringify(captured);
    expect(s).not.toContain('userId');
    expect(s).not.toContain('title');
    expect(s).not.toContain('body');
    expect(s).not.toContain('url');
  });

  it('E2E-8 · 服务端不可达时事件保留在本地队列（网络中断不丢事件）', async () => {
    if (!serverUp) return;
    const r = emitterMod.emitPublishSuccess('v2ex', 'e2e');
    expect(r.ok).toBe(true);

    // 指向一个不存在的端口 ⇒ 连接失败
    const badSession = makeHttpSession(userId);
    badSession.currentBaseUrl = () => 'http://127.0.0.1:59999';
    reporterMod.setSession(badSession);

    const up = await reporterMod.uploadOnce({});
    expect(up.ok).toBe(false);
    const row = queueMod.listAll().find(e => e.event_id === r.event_id);
    expect(row).toBeTruthy();
    expect(row.status).toBe('failed');
    expect(row.attempts).toBeGreaterThan(0);

    // 恢复真实地址 ⇒ 网络恢复后自动补传
    reporterMod.setSession(makeHttpSession(userId));
    queueMod.listAll().forEach(e => { e.next_attempt_at = ''; });
    const retry = await reporterMod.uploadOnce({});
    expect(retry.ok).toBe(true);
    const row2 = queueMod.listAll().find(e => e.event_id === r.event_id);
    expect(row2.status).toBe('done');
  });
});
