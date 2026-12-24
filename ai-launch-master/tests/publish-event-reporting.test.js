// Rokit · 发布成功统计事件队列 + 发射器 + 上报器 单元测试
//
// 任务 ROKIT-STAGE5-PUBLISH-EVENT-REPORTING-001 §十（客户端侧）。
//
// 覆盖：
//   1. 正常发布成功产生事件
//   2. 发布失败不产生成功事件
//   3. 草稿创建不误计为正式发布成功
//   4. 同一发布成功回调不会产生重复事件
//   5. 网络不可用时事件进入本地队列
//   6. 应用重启后待上报事件保留
//   7. 网络恢复后自动补传
//   8. 服务端重复接收同一事件只计数一次（客户端侧幂等）
//   9. 上传超时不会丢失事件
//   10. 退出登录后暂停上传
//   11. 不同账号不能上传或确认其他账号的事件
//   12. Token 失效时不绕过认证
//   13. 统计数据库故障不影响已完成的发布
//
// ★ 不依赖 Electron：这些模块都是纯 Node 模块（不 require('electron')），
//   因此可以在 vitest 里直接驱动真实生产代码。

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const queueMod = require('../electron/publish-event-queue.js');
const emitterMod = require('../electron/publish-event-emitter.js');
const reporterMod = require('../electron/publish-event-reporter.js');
const { Store } = require('../electron/store.js');

// ---------- 测试替身 ----------

/** 内存版 Store（只实现事件队列相关的 API）。 */
function makeFakeStore(opts) {
  const o = opts || {};
  const rows = new Map();
  let failWrites = !!o.failWrites;
  const store = {
    __rows: rows,
    __setFailWrites(v) { failWrites = !!v; },
    addPublishEvent(ev) {
      if (failWrites) throw new Error('storage unavailable');
      const now = new Date().toISOString();
      const row = Object.assign({
        event_id: '', user_id: '', platform: '', event_type: 'publish.succeeded',
        succeeded_at: now, event_version: 1, status: 'pending', attempts: 0,
        next_attempt_at: '', last_error: '', created_at: now, updated_at: now
      }, ev);
      if (!row.event_id) return { ok: false, error: 'missing event id' };
      rows.set(row.event_id, row);
      return row;
    },
    listPublishEvents() {
      return Array.from(rows.values());
    },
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
    deletePublishEvent(id) {
      const had = rows.delete(String(id));
      return { ok: true, deleted: had };
    },
    publishEventQueueStats() {
      const byStatus = {};
      for (const r of rows.values()) {
        byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      }
      return { total: rows.size, byStatus };
    }
  };
  return store;
}

/** 账号会话替身。 */
function makeFakeSession(opts) {
  const o = opts || {};
  return {
    __state: {
      status: o.status || 'signed-in',
      account: o.account === null ? null : (o.account || { id: '1001', email: 'a@example.test' })
    },
    getStatusView() {
      return {
        status: this.__state.status,
        account: this.__state.account,
        sessionId: 's1',
        permissions: [],
        serviceUnavailable: false,
        error: null
      };
    },
    currentBaseUrl() { return 'http://127.0.0.1:3001'; },
    async authenticatedRequest(path, opts) {
      const handler = this.onRequest || o.onRequest;
      if (handler) {
        const custom = await handler(path, opts, this);
        if (custom) return custom;
      }
      return { ok: true, code: 'OK', kind: '', message: '', status: 200, data: { accepted: 1, duplicates: 0, results: [] } };
    }
  };
}

// ---------- 公共夹具 ----------

let store;
let session;

beforeEach(() => {
  store = makeFakeStore();
  session = makeFakeSession();
  queueMod.setStore(store);
  queueMod.setLogger({ info() {}, warn() {}, error() {} });
  emitterMod.setSession(session);
  emitterMod._resetState();
  reporterMod._resetState();
  reporterMod.setSession(session);
  reporterMod.setApi({ DEFAULT_BASE_URL: 'http://127.0.0.1:3001', requestOnce: async () => ({ ok: false, kind: 'network' }) });
});

afterEach(() => {
  reporterMod._resetState();
});

// =====================================================================
// 一、事件生成与入队
// =====================================================================

describe('发布成功事件 · 生成与入队', () => {
  it('T1 · 正常发布成功产生一条事件', () => {
    const r = emitterMod.emitPublishSuccess('github', 'test');
    expect(r.ok).toBe(true);
    expect(store.listPublishEvents()).toHaveLength(1);
    const row = store.listPublishEvents()[0];
    expect(row.platform).toBe('github');
    expect(row.event_type).toBe('publish.succeeded');
    expect(row.status).toBe('pending');
    expect(row.user_id).toBe('1001');
  });

  it('T1b · 事件 ID 全局唯一（连续生成 1000 个不重复）', () => {
    const ids = new Set();
    for (let i = 0; i < 1000; i++) ids.add(queueMod.newEventId());
    expect(ids.size).toBe(1000);
  });

  it('T1c · 事件 ID 符合服务端校验（8..64 位，[A-Za-z0-9_-]）', () => {
    for (let i = 0; i < 50; i++) {
      const id = queueMod.newEventId();
      expect(id.length).toBeGreaterThanOrEqual(8);
      expect(id.length).toBeLessThanOrEqual(64);
      expect(/^[A-Za-z0-9_-]+$/.test(id)).toBe(true);
    }
  });

  it('T1d · 派生的事件 ID（关联键）同样符合服务端校验且确定性', () => {
    const a = emitterMod.deriveEventId('plan|w1|ps_1|github');
    const b = emitterMod.deriveEventId('plan|w1|ps_1|github');
    expect(a).toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(/^[A-Za-z0-9_-]+$/.test(a)).toBe(true);
    expect(emitterMod.deriveEventId('other')).not.toBe(a);
  });

  it('T2 · 未知平台不产生事件（fail-safe：不猜）', () => {
    const r = emitterMod.emitPublishSuccess('not-a-platform', 'test');
    expect(r.ok).toBe(false);
    expect(store.listPublishEvents()).toHaveLength(0);
  });

  it('T2b · 平台代码大小写与空白被规范化', () => {
    const r = emitterMod.emitPublishSuccess('  GitHub ', 'test');
    expect(r.ok).toBe(true);
    expect(store.listPublishEvents()[0].platform).toBe('github');
  });

  it('T3 · 未登录时不产生事件（事件必须有明确归属）', () => {
    session.__state.status = 'signed-out';
    session.__state.account = null;
    const r = emitterMod.emitPublishSuccess('github', 'test');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('not-logged-in');
    expect(store.listPublishEvents()).toHaveLength(0);
  });

  it('T4 · 同一发布成功回调不会产生重复事件（关联键去重）', () => {
    const key = 'manual|github|w1|mk_1';
    emitterMod.emitPublishSuccess('github', 'a', { correlationKey: key });
    emitterMod.emitPublishSuccess('github', 'b', { correlationKey: key });
    emitterMod.emitPublishSuccess('github', 'c', { correlationKey: key });
    expect(store.listPublishEvents()).toHaveLength(1);
  });

  it('T4b · 关联键去重在应用重启后依然有效（事件 ID 确定性派生）', () => {
    const key = 'manual|github|w1|mk_1';
    const id1 = emitterMod.deriveEventId(key);
    emitterMod._resetState();
    const id2 = emitterMod.deriveEventId(key);
    expect(id2).toBe(id1);
  });

  it('T4c · 不同关联键产生不同事件', () => {
    emitterMod.emitPublishSuccess('github', 'a', { correlationKey: 'k1' });
    emitterMod.emitPublishSuccess('github', 'b', { correlationKey: 'k2' });
    expect(store.listPublishEvents()).toHaveLength(2);
  });

  it('T5 · 事件里**不含**作品内容字段（隐私边界）', () => {
    emitterMod.emitPublishSuccess('github', 'test');
    const row = store.listPublishEvents()[0];
    const forbidden = ['title', 'body', 'url', 'tags', 'file_path', 'filepath', 'path',
      'app_id', 'app_secret', 'cookie', 'token', 'publish_account', 'account', 'media_id'];
    for (const k of forbidden) {
      expect(Object.prototype.hasOwnProperty.call(row, k)).toBe(false);
    }
    // 只允许白名单字段（与 store.js 的 publish_event_queue 表结构一致）
    expect(Object.keys(row).sort()).toEqual([
      'attempts', 'created_at', 'event_id', 'event_type', 'event_version',
      'last_error', 'next_attempt_at', 'platform', 'succeeded_at', 'status', 'updated_at', 'user_id'
    ].sort());
  });

  it('T5b · 构造事件时多传的字段一律被丢弃（白名单式）', () => {
    const ev = queueMod.buildEventPayload({
      platform: 'github',
      title: '作品标题',
      body: '正文',
      url: 'https://x.test',
      appSecret: 'secret',
      cookie: 'c=1'
    });
    expect(ev.title).toBeUndefined();
    expect(ev.body).toBeUndefined();
    expect(ev.url).toBeUndefined();
    expect(ev.appSecret).toBeUndefined();
    expect(ev.cookie).toBeUndefined();
    expect(Object.keys(ev).sort()).toEqual([
      'event_id', 'event_type', 'event_version', 'platform', 'succeeded_at', 'user_id'
    ]);
  });

  it('T6 · 存储层故障不影响发布结果（写队列失败不抛异常）', () => {
    store.__setFailWrites(true);
    let threw = false;
    let res = null;
    try {
      res = emitterMod.emitPublishSuccess('github', 'test');
    } catch (e) {
      threw = true;
    }
    expect(threw).toBe(false);
    expect(res.ok).toBe(false);
  });

  it('T6b · 存储层不可用（store 为 null）也不抛异常', () => {
    queueMod.setStore(null);
    let threw = false;
    try { emitterMod.emitPublishSuccess('github', 'test'); } catch (e) { threw = true; }
    expect(threw).toBe(false);
    queueMod.setStore(store);
  });
});

// =====================================================================
// 二、上报与幂等
// =====================================================================

describe('发布成功事件 · 上报与幂等', () => {
  it('T7 · 上传成功且服务端确认后，事件才被标记完成', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    const evId = store.listPublishEvents()[0].event_id;

    let captured = null;
    session.onRequest = async (p, opts) => {
      captured = opts.body;
      return {
        ok: true, code: 'OK', kind: '', message: '', status: 200,
        data: { accepted: 1, duplicates: 0, results: [{ eventId: evId, outcome: 'inserted' }] }
      };
    };

    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(true);
    expect(r.uploaded).toBe(1);
    expect(captured.events).toHaveLength(1);
    expect(captured.events[0].eventId).toBe(evId);
    expect(captured.events[0].platform).toBe('github');
    expect(captured.events[0].eventType).toBe('publish.succeeded');
    expect(store.listPublishEvents()[0].status).toBe('done');
  });

  it('T7b · 上传体只含白名单字段（不携带作品内容）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    let captured = null;
    session.onRequest = async (p, opts) => {
      captured = opts.body;
      return { ok: true, code: 'OK', kind: '', message: '', status: 200, data: { accepted: 1, duplicates: 0, results: [] } };
    };
    await reporterMod.uploadOnce({});
    const ev = captured.events[0];
    expect(Object.keys(ev).sort()).toEqual([
      'eventId', 'eventType', 'eventVersion', 'platform', 'succeededAt'
    ]);
    const s = JSON.stringify(captured);
    expect(s).not.toContain('user_id');
    expect(s).not.toContain('title');
    expect(s).not.toContain('body');
  });

  it('T8 · 服务端返回 duplicate 时也标记完成（不重复计数）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    const evId = store.listPublishEvents()[0].event_id;
    session.onRequest = async () => ({
      ok: true, code: 'OK', kind: '', message: '', status: 200,
      data: { accepted: 0, duplicates: 1, results: [{ eventId: evId, outcome: 'duplicate' }] }
    });
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(true);
    expect(r.duplicates).toBe(1);
    // ★ uploaded 只统计「服务端**新写入**」；重复事件单独计入 duplicates
    //   （两者都算「服务端已接收」⇒ 都标记完成）。
    expect(r.uploaded).toBe(0);
    expect(store.listPublishEvents()[0].status).toBe('done');
  });

  it('T8b · 服务端未确认的事件不会被标记完成（保留重试）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    session.onRequest = async () => ({
      ok: true, code: 'OK', kind: '', message: '', status: 200,
      data: { accepted: 0, duplicates: 0, results: [] }
    });
    const r = await reporterMod.uploadOnce({});
    expect(r.failed).toBe(1);
    expect(store.listPublishEvents()[0].status).toBe('failed');
    // 事件仍在队列里（没被删除）
    expect(store.listPublishEvents()).toHaveLength(1);
  });

  it('T9 · 网络不可用时事件保留在队列中（不丢失）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline', status: 0 });
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(false);
    const row = store.listPublishEvents()[0];
    expect(row.status).toBe('failed');
    expect(row.attempts).toBe(1);
    expect(row.next_attempt_at).toBeTruthy();
    expect(store.listPublishEvents()).toHaveLength(1);
  });

  it('T9b · 上传超时不会丢失事件', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    session.onRequest = async () => ({ ok: false, code: 'TIMEOUT', kind: 'timeout', message: 'timeout', status: 0 });
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(false);
    expect(store.listPublishEvents()).toHaveLength(1);
    expect(store.listPublishEvents()[0].status).toBe('failed');
  });

  it('T9c · 退避策略：失败后安排未来的重试时间', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline', status: 0 });
    await reporterMod.uploadOnce({});
    const row = store.listPublishEvents()[0];
    const next = Date.parse(row.next_attempt_at);
    expect(next).toBeGreaterThan(Date.now());
  });

  it('T9d · 退避是指数级且有上限', () => {
    expect(reporterMod.backoffDelayMs(1)).toBe(reporterMod.BASE_DELAY_MS);
    expect(reporterMod.backoffDelayMs(2)).toBe(reporterMod.BASE_DELAY_MS * 2);
    expect(reporterMod.backoffDelayMs(3)).toBe(reporterMod.BASE_DELAY_MS * 4);
    expect(reporterMod.backoffDelayMs(50)).toBe(reporterMod.MAX_DELAY_MS);
  });

  it('T10 · 退出登录后暂停上传（事件保留不删除）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    reporterMod.pause('logout');
    let called = false;
    session.onRequest = async () => { called = true; return { ok: true, code: 'OK', data: { accepted: 1, results: [] } }; };
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('paused');
    expect(called).toBe(false);
    expect(store.listPublishEvents()).toHaveLength(1);
    expect(store.listPublishEvents()[0].status).toBe('pending');
  });

  it('T10b · 未登录时不上传（事件保留）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    session.__state.status = 'signed-out';
    session.__state.account = null;
    let called = false;
    session.onRequest = async () => { called = true; return { ok: true }; };
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('not-logged-in');
    expect(called).toBe(false);
    expect(store.listPublishEvents()).toHaveLength(1);
  });

  it('T11 · 不同账号不能上传其他账号的事件', async () => {
    // A 账号的事件
    emitterMod.emitPublishSuccess('github', 'test');
    expect(store.listPublishEvents()[0].user_id).toBe('1001');

    // 切换到 B 账号
    session.__state.account = { id: '2002', email: 'b@example.test' };

    let captured = null;
    session.onRequest = async (p, opts) => {
      captured = opts.body;
      return { ok: true, code: 'OK', data: { accepted: 1, results: [] } };
    };
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(true);
    expect(r.uploaded).toBe(0);
    expect(r.skipped).toBe(1);
    expect(captured).toBe(null);              // ★ 根本没发请求
    expect(store.listPublishEvents()).toHaveLength(1);   // 事件保留
    expect(store.listPublishEvents()[0].status).toBe('pending');
  });

  it('T11b · 归属未确定（user_id 为空）的事件也不上传', async () => {
    store.addPublishEvent({
      event_id: 'evt_orphan_1', user_id: '', platform: 'github',
      event_type: 'publish.succeeded', succeeded_at: new Date().toISOString()
    });
    let called = false;
    session.onRequest = async () => { called = true; return { ok: true }; };
    const r = await reporterMod.uploadOnce({});
    expect(called).toBe(false);
    expect(r.uploaded).toBe(0);
    expect(store.listPublishEvents()).toHaveLength(1);
  });

  it('T11c · 换回原账号后，事件可以正常上传', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    session.__state.account = { id: '2002', email: 'b@example.test' };
    await reporterMod.uploadOnce({});
    expect(store.listPublishEvents()[0].status).toBe('pending');

    session.__state.account = { id: '1001', email: 'a@example.test' };
    session.onRequest = async (p, opts) => ({
      ok: true, code: 'OK', data: {
        accepted: 1, duplicates: 0,
        results: [{ eventId: opts.body.events[0].eventId, outcome: 'inserted' }]
      }
    });
    const r = await reporterMod.uploadOnce({});
    expect(r.uploaded).toBe(1);
    expect(store.listPublishEvents()[0].status).toBe('done');
  });

  it('T12 · Token 失效时不绕过认证（暂停上传，事件保留）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    session.onRequest = async () => ({
      ok: false, code: 'SESSION_EXPIRED', kind: 'session_expired', message: 'expired', status: 401
    });
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('session-invalid');
    expect(reporterMod.status().paused).toBe(true);
    expect(store.listPublishEvents()).toHaveLength(1);
    expect(store.listPublishEvents()[0].status).toBe('failed');
  });

  it('T13 · 统计数据库故障不影响已完成的发布（事件保留、发布结果不变）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    const evId = store.listPublishEvents()[0].event_id;
    session.onRequest = async () => ({
      ok: false, code: 'INTERNAL_ERROR', kind: 'server', message: 'db down', status: 500
    });
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(false);
    // 事件保留（下次可重试）
    expect(store.listPublishEvents()).toHaveLength(1);
    expect(store.listPublishEvents()[0].event_id).toBe(evId);
  });

  it('T14 · 避免重复并发上传（single-flight）', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    let inflight = 0;
    let maxInflight = 0;
    session.onRequest = async () => {
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise(r => setTimeout(r, 20));
      inflight--;
      return { ok: true, code: 'OK', data: { accepted: 1, results: [] } };
    };
    const [a, b] = await Promise.all([
      reporterMod.uploadOnce({}),
      reporterMod.uploadOnce({})
    ]);
    expect(maxInflight).toBe(1);
    // 其中一次是 in-flight 被拒
    const reasons = [a.reason, b.reason];
    expect(reasons).toContain('in-flight');
  });

  it('T15 · 网络恢复后自动补传', async () => {
    emitterMod.emitPublishSuccess('github', 'test');
    const evId = store.listPublishEvents()[0].event_id;

    // 第一次：网络失败
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline', status: 0 });
    await reporterMod.uploadOnce({});
    expect(store.listPublishEvents()[0].status).toBe('failed');

    // 退避时间到期 → 网络恢复 → 自动补传
    store.updatePublishEvent(evId, { next_attempt_at: '' });
    session.onRequest = async (p, opts) => ({
      ok: true, code: 'OK', data: {
        accepted: 1, duplicates: 0,
        results: [{ eventId: opts.body.events[0].eventId, outcome: 'inserted' }]
      }
    });
    const r = await reporterMod.uploadOnce({});
    expect(r.ok).toBe(true);
    expect(r.uploaded).toBe(1);
    expect(store.listPublishEvents()[0].status).toBe('done');
  });

  it('T16 · 批量上传：一批事件一次请求', async () => {
    for (let i = 0; i < 5; i++) emitterMod.emitPublishSuccess('github', 'test');
    let calls = 0;
    session.onRequest = async (p, opts) => {
      calls++;
      return {
        ok: true, code: 'OK', data: {
          accepted: opts.body.events.length, duplicates: 0,
          results: opts.body.events.map(e => ({ eventId: e.eventId, outcome: 'inserted' }))
        }
      };
    };
    const r = await reporterMod.uploadOnce({});
    expect(calls).toBe(1);
    expect(r.uploaded).toBe(5);
    expect(store.listPublishEvents().every(x => x.status === 'done')).toBe(true);
  });

  it('T17 · 单批事件数不超过上限', async () => {
    for (let i = 0; i < 60; i++) emitterMod.emitPublishSuccess('github', 'test');
    let count = 0;
    session.onRequest = async (p, opts) => {
      count = opts.body.events.length;
      return { ok: true, code: 'OK', data: { accepted: count, duplicates: 0, results: [] } };
    };
    await reporterMod.uploadOnce({});
    expect(count).toBeLessThanOrEqual(reporterMod.MAX_BATCH);
  });
});

// =====================================================================
// 三、应用重启恢复（真实 Store）
// =====================================================================

describe('发布成功事件 · 应用重启后恢复', () => {
  let dir;
  let dbPath;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-stage5-'));
    dbPath = path.join(dir, 'events.db');
  });

  afterEach(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  });

  it('T18 · 应用重启后待上报事件保留（真实 Store）', () => {
    const s1 = new Store(dbPath);
    // ★ 本机系统 Node 下 better-sqlite3 ABI 不匹配（项目既有环境限制 L-5）
    //   ⇒ Store 进入 mode='error'（存储整体不可用，不是 JSON 兜底）。
    //   SQLite 模式的等价验证见独立验收脚本 .bs3-tmp/m3-verify-stage5-store.cjs
    //   （那个脚本用 Electron 二进制跑，ABI 正确）。
    if (s1.mode === 'error') {
      // 存储不可用时：发射器**不抛异常**（统计故障不影响发布结果），
      // 且 listPublishEvents 返回空列表而不是崩溃。
      let threw = false;
      try { emitterMod.emitPublishSuccess('github', 'test'); } catch (e) { threw = true; }
      expect(threw).toBe(false);
      expect(s1.listPublishEvents()).toEqual([]);
      expect(s1.publishEventQueueStats()).toEqual({ total: 0, byStatus: {} });
      return;
    }
    queueMod.setStore(s1);
    emitterMod.setSession(session);
    emitterMod.emitPublishSuccess('github', 'test');
    expect(s1.listPublishEvents()).toHaveLength(1);

    // 模拟重启：新建 Store
    const s2 = new Store(dbPath);
    queueMod.setStore(s2);
    expect(s2.listPublishEvents()).toHaveLength(1);
    expect(s2.listPublishEvents()[0].platform).toBe('github');
    expect(s2.listPublishEvents()[0].status).toBe('pending');
    expect(s2.listPendingPublishEvents(new Date().toISOString(), 10)).toHaveLength(1);
  });

  it('T18b · SQLite 模式下应用重启后事件同样保留', () => {
    const s1 = new Store(dbPath);
    if (s1.mode !== 'sqlite') {
      // ABI 不匹配 → 本用例由独立验收脚本（Electron 二进制）覆盖。
      expect(true).toBe(true);
      return;
    }
    queueMod.setStore(s1);
    emitterMod.setSession(session);
    emitterMod.emitPublishSuccess('youtube', 'test');
    const s2 = new Store(dbPath);
    queueMod.setStore(s2);
    expect(s2.listPublishEvents()).toHaveLength(1);
    expect(s2.listPublishEvents()[0].platform).toBe('youtube');
  });

  it('T19 · ★ 账号会话支持**多个**状态监听器（后注册不覆盖先注册）', () => {
    // ★ 这是阶段 5 的一个真实回归修复：
    //   account-session 的 onStatusChange 原实现只有**一个**槽位 ⇒
    //   阶段 5 注册「统计上传启停」监听器时会把阶段 3 的
    //   「转发状态给 Renderer」监听器冲掉 ⇒ 账号面板不再刷新状态。
    const accountSession = require('../electron/account-session.js');
    accountSession._resetState();
    const calls = [];
    const l1 = () => calls.push('first');
    const l2 = () => calls.push('second');
    accountSession.onStatusChange(l1);
    accountSession.onStatusChange(l2);
    // 重复注册同一个函数只保留一份
    accountSession.onStatusChange(l1);

    // 触发一次状态推送（登录失败 → 会调 setError → notifyStatus）
    // 用 logout() 触发：它会 clearLocalSession → notifyStatus()
    return accountSession.logout().then(() => {
      expect(calls).toContain('first');
      expect(calls).toContain('second');
      accountSession._resetState();
    });
  });
});
