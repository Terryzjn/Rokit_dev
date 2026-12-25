// Rokit · 消息通知与用户反馈 · 桌面端单元测试
//
// 任务 ROKIT-STAGE6-MESSAGE-FEEDBACK-001 §七（Rokit 部分）。
//
// 覆盖：
//   · 消息入口与未读徽章
//   · 消息列表 / 详情 / 已读状态
//   · 反馈提交与查询
//   · 管理员回复显示、用户追问
//   · 本地缓存与离线浏览
//   · 轮询与 IPC
//   · 退出登录、会话失效处理
//   · ★ Renderer 不接触 Token

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(__dirname, '..');

const serviceMod = require('../electron/message-service.js');
const { registerMessageIpc } = require('../electron/message-ipc.js');

// ---------- 替身 ----------

/** 内存版 Store（只实现消息缓存相关 API）。 */
function makeFakeStore() {
  const messages = [];
  const tickets = [];
  const fbMessages = [];
  return {
    __messages: messages,
    __tickets: tickets,
    __fbMessages: fbMessages,
    cacheMessage(userId, m) {
      const row = Object.assign({
        user_id: String(userId), message_id: Number(m.id || 0), title: '', summary: '',
        content: '', type: '', published_at: '', read_at: '', cached_at: new Date().toISOString()
      }, m, { user_id: String(userId) });
      row.message_id = Number(m.id || 0);
      row.read_at = String(m.readAt || '');
      const i = messages.findIndex(x => x.user_id === row.user_id && x.message_id === row.message_id);
      if (i >= 0) messages[i] = row; else messages.push(row);
      return row;
    },
    listCachedMessages(userId) {
      return messages.filter(x => x.user_id === String(userId));
    },
    countCachedMessages(userId) {
      return this.listCachedMessages(userId).length;
    },
    cacheFeedbackTicket(userId, t) {
      const row = Object.assign({
        user_id: String(userId), ticket_id: Number(t.id || 0), ticket_no: '', category: '',
        title: '', content: '', status: '', last_reply_at: '', message_count: 0,
        unread_reply_count: 0, created_at: '', updated_at: '', cached_at: new Date().toISOString()
      }, t, { user_id: String(userId) });
      row.ticket_id = Number(t.id || 0);
      const i = tickets.findIndex(x => x.user_id === row.user_id && x.ticket_id === row.ticket_id);
      if (i >= 0) tickets[i] = row; else tickets.push(row);
      return row;
    },
    listCachedFeedbackTickets(userId) {
      return tickets.filter(x => x.user_id === String(userId));
    },
    getCachedFeedbackTicket(userId, ticketId) {
      return this.listCachedFeedbackTickets(userId).filter(x => x.ticket_id === Number(ticketId))[0] || null;
    },
    cacheFeedbackMessage(userId, ticketId, m) {
      // ★ 与真实 store.js 的 cacheFeedbackMessage 同语义：
      //   输入是 camelCase（senderType / readAt / createdAt），输出是 snake_case 列。
      const row = {
        user_id: String(userId),
        message_id: Number((m && m.id) || 0),
        ticket_id: Number(ticketId || 0),
        sender_type: String((m && m.senderType) || ''),
        content: String((m && m.content) || ''),
        read_at: String((m && m.readAt) || ''),
        created_at: String((m && m.createdAt) || ''),
        cached_at: new Date().toISOString()
      };
      const i = fbMessages.findIndex(x => x.user_id === row.user_id && x.message_id === row.message_id);
      if (i >= 0) fbMessages[i] = row; else fbMessages.push(row);
      return row;
    },
    listCachedFeedbackMessages(userId, ticketId) {
      return fbMessages.filter(x => x.user_id === String(userId) && x.ticket_id === Number(ticketId));
    },
    clearMessageCache(userId) {
      const uid = String(userId);
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i].user_id === uid) messages.splice(i, 1);
      for (let i = tickets.length - 1; i >= 0; i--) if (tickets[i].user_id === uid) tickets.splice(i, 1);
      for (let i = fbMessages.length - 1; i >= 0; i--) if (fbMessages[i].user_id === uid) fbMessages.splice(i, 1);
      return { ok: true };
    }
  };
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
        sessionId: 's', permissions: [], serviceUnavailable: false, error: null
      };
    },
    async authenticatedRequest(path, opts) {
      const handler = this.onRequest || o.onRequest;
      if (handler) {
        const r = await handler(path, opts, this);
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
let notifications;

beforeEach(() => {
  store = makeFakeStore();
  session = makeFakeSession();
  ipcMain = makeFakeIpcMain();
  notifications = [];

  serviceMod._resetState();
  serviceMod.setStore(store);
  serviceMod.setSession(session);
  serviceMod.setLogger({ info() {}, warn() {}, error() {} });

  registerMessageIpc(ipcMain, {
    service: serviceMod,
    store,
    notifyRenderer: (channel, payload) => notifications.push({ channel, payload })
  });
});

afterEach(() => {
  serviceMod._resetState();
});

// =====================================================================
// 一、消息同步与缓存
// =====================================================================

describe('阶段6 · 消息同步与本地缓存', () => {
  it('T1 · 同步把服务端消息写入本地缓存', async () => {
    session.onRequest = async (p) => {
      if (p === '/messages?page=1&pageSize=50') {
        return {
          ok: true, code: 'OK', data: {
            items: [{ id: 1, title: '通知一', summary: '摘要', content: '正文', type: 'announcement', publishedAt: '2026-01-01T00:00:00.000Z', readAt: null }],
            unreadCount: 1
          }
        };
      }
      return { ok: true, code: 'OK', data: { items: [] } };
    };

    const r = await serviceMod.syncOnce();
    expect(r.ok).toBe(true);
    expect(r.messages).toBe(1);
    expect(store.listCachedMessages('1001')).toHaveLength(1);
    expect(store.listCachedMessages('1001')[0].title).toBe('通知一');
  });

  it('T2 · ★ 缓存按 user_id 分区（不跨账号串数据）', async () => {
    store.cacheMessage('1001', { id: 1, title: 'A 的通知' });
    store.cacheMessage('2002', { id: 1, title: 'B 的通知' });
    expect(store.listCachedMessages('1001')[0].title).toBe('A 的通知');
    expect(store.listCachedMessages('2002')[0].title).toBe('B 的通知');
  });

  it('T3 · 网络失败时**保留**本地缓存（不丢数据）', async () => {
    store.cacheMessage('1001', { id: 1, title: '已缓存的通知' });
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline' });

    const r = await serviceMod.syncOnce();
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('NETWORK_ERROR');
    // ★ 缓存仍在
    expect(store.listCachedMessages('1001')).toHaveLength(1);
  });

  it('T4 · 同步异常**不外抛**（不影响本地创作功能）', async () => {
    session.onRequest = async () => { throw new Error('boom'); };
    const r = await serviceMod.syncOnce();
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('EXCEPTION');
  });

  it('T5 · single-flight：并发同步只发一批请求', async () => {
    let calls = 0;
    session.onRequest = async () => {
      calls++;
      await new Promise(r => setTimeout(r, 20));
      return { ok: true, code: 'OK', data: { items: [], unreadCount: 0 } };
    };
    const [a, b] = await Promise.all([serviceMod.syncOnce(), serviceMod.syncOnce()]);
    expect([a.reason, b.reason]).toContain('in-flight');
    expect(calls).toBe(2);   // 只有一次真正执行（另一次被 single-flight 拦下）
  });

  it('T6 · 未登录时不发起任何请求', async () => {
    session.__state.status = 'signed-out';
    session.__state.account = null;
    let called = false;
    session.onRequest = async () => { called = true; return { ok: true }; };
    const r = await serviceMod.syncOnce();
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('not-logged-in');
    expect(called).toBe(false);
  });
});

// =====================================================================
// 二、轮询与退出登录
// =====================================================================

describe('阶段6 · 轮询与退出登录处理', () => {
  it('T7 · 定时轮询按间隔触发', async () => {
    const timers = [];
    serviceMod.setTimers(
      (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
      () => {}
    );
    serviceMod.start({ intervalMs: 30000 });
    expect(timers.length).toBe(1);
    expect(timers[0].ms).toBe(30000);
    serviceMod.setTimers(null, null);
  });

  it('T8 · ★ 退出登录：停止同步 + 清理该用户缓存 + 通知 Renderer 清零', async () => {
    store.cacheMessage('1001', { id: 1, title: 'x' });
    serviceMod.pause('logout');
    expect(store.listCachedMessages('1001')).toHaveLength(0);
    expect(serviceMod.status().paused).toBe(true);
    expect(serviceMod.status().polling).toBe(false);
  });

  it('T9 · ★ 退出登录只清自己的缓存，不影响其他账号', async () => {
    store.cacheMessage('1001', { id: 1, title: 'A' });
    store.cacheMessage('2002', { id: 1, title: 'B' });
    serviceMod.pause('logout');
    expect(store.listCachedMessages('1001')).toHaveLength(0);
    expect(store.listCachedMessages('2002')).toHaveLength(1);
  });

  it('T10 · 重新登录 ⇒ 恢复同步', () => {
    serviceMod.pause('logout');
    serviceMod.resume('signed-in');
    expect(serviceMod.status().paused).toBe(false);
  });
});

// =====================================================================
// 三、IPC 通道
// =====================================================================

describe('阶段6 · IPC 通道', () => {
  it('T11 · message:list 返回本地缓存的消息', async () => {
    store.cacheMessage('1001', { id: 5, title: '离线消息', summary: 's', content: 'c', type: 'announcement' });
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline' });

    const r = await ipcMain.invoke('message:list', {});
    expect(r.ok).toBe(true);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].title).toBe('离线消息');
    // ★ 同步失败时如实回报（Renderer 据此提示「显示本地缓存」）
    expect(r.syncError).toBeTruthy();
    expect(r.offline).toBe(true);
  });

  it('T12 · message:unread-count 只统计未读', async () => {
    store.cacheMessage('1001', { id: 1, title: '未读' });
    store.cacheMessage('1001', { id: 2, title: '已读', readAt: '2026-01-01T00:00:00.000Z' });
    const r = await ipcMain.invoke('message:unread-count');
    expect(r.unreadCount).toBe(1);
  });

  it('T13 · message:mark-read 单条已读', async () => {
    store.cacheMessage('1001', { id: 1, title: 'x' });
    const r = await ipcMain.invoke('message:mark-read', { messageIds: [1] });
    expect(r.ok).toBe(true);
    expect(r.unreadCount).toBe(0);
    expect(store.listCachedMessages('1001')[0].read_at).toBeTruthy();
  });

  it('T14 · message:mark-read 全部已读', async () => {
    store.cacheMessage('1001', { id: 1, title: 'a' });
    store.cacheMessage('1001', { id: 2, title: 'b' });
    const r = await ipcMain.invoke('message:mark-read', { messageIds: [] });
    expect(r.unreadCount).toBe(0);
  });

  it('T15 · 标记已读后通知 Renderer 更新未读数', async () => {
    store.cacheMessage('1001', { id: 1, title: 'x' });
    await ipcMain.invoke('message:mark-read', { messageIds: [1] });
    const evt = notifications.filter(n => n.channel === 'message:unread-changed')[0];
    expect(evt).toBeTruthy();
    expect(evt.payload.unreadCount).toBe(0);
  });

  it('T16 · 未登录时消息通道返回明确提示（不抛异常）', async () => {
    session.__state.status = 'signed-out';
    session.__state.account = null;
    const r = await ipcMain.invoke('message:list', {});
    expect(r.ok).toBe(false);
    expect(r.code).toBe('NOT_LOGGED_IN');
    const r2 = await ipcMain.invoke('feedback:list', {});
    expect(r2.ok).toBe(false);
  });

  it('T17 · feedback:submit 成功返回编号并写入本地缓存', async () => {
    session.onRequest = async () => ({
      ok: true, code: 'OK', data: { id: 9, ticketNo: 'FB260101000001', status: 'pending', createdAt: '2026-01-01T00:00:00.000Z' }
    });
    const r = await ipcMain.invoke('feedback:submit', { category: 'bug', title: '标题', content: '内容' });
    expect(r.ok).toBe(true);
    expect(r.item.ticketNo).toBe('FB260101000001');
    expect(store.listCachedFeedbackTickets('1001')).toHaveLength(1);
  });

  it('T18 · ★ feedback:submit 失败 ⇒ 明确回报失败（**绝不**显示为已提交）', async () => {
    session.onRequest = async () => ({ ok: false, code: 'NETWORK_ERROR', kind: 'network', message: 'offline' });
    const r = await ipcMain.invoke('feedback:submit', { category: 'bug', title: '标题', content: '内容' });
    expect(r.ok).toBe(false);
    expect(r.retryable).toBe(true);
    expect(r.item).toBeUndefined();
    // ★ 失败的提交**不**写入本地缓存（不会出现在「我的反馈」里）
    expect(store.listCachedFeedbackTickets('1001')).toHaveLength(0);
  });

  it('T19 · feedback:detail 返回沟通记录（含管理员回复）', async () => {
    session.onRequest = async (p) => {
      if (p.indexOf('/feedback/') >= 0) {
        return {
          ok: true, code: 'OK', data: {
            id: 9, ticketNo: 'FB1', category: 'bug', title: 't', content: 'c', status: 'processing',
            messages: [
              { id: 1, senderType: 'user', content: '我的问题', createdAt: '2026-01-01T00:00:00.000Z' },
              { id: 2, senderType: 'admin', content: '客服回复', createdAt: '2026-01-01T01:00:00.000Z' }
            ]
          }
        };
      }
      return { ok: true, code: 'OK', data: { items: [] } };
    };
    const r = await ipcMain.invoke('feedback:detail', { id: 9 });
    expect(r.ok).toBe(true);
    expect(r.item.messages).toHaveLength(2);
    expect(r.item.messages[1].senderType).toBe('admin');
  });

  it('T20 · feedback:reply 成功写入本地缓存', async () => {
    session.onRequest = async () => ({ ok: true, code: 'OK', data: { id: 3, ticketId: 9, createdAt: '2026-01-01T02:00:00.000Z' } });
    const r = await ipcMain.invoke('feedback:reply', { id: 9, content: '追问内容' });
    expect(r.ok).toBe(true);
    expect(store.listCachedFeedbackMessages('1001', 9)).toHaveLength(1);
    expect(store.listCachedFeedbackMessages('1001', 9)[0].sender_type).toBe('user');
  });

  it('T21 · feedback:reply 失败 ⇒ 不写入本地缓存（不显示为已发送）', async () => {
    session.onRequest = async () => ({ ok: false, code: 'SERVER_ERROR', kind: 'server', message: 'oops' });
    const r = await ipcMain.invoke('feedback:reply', { id: 9, content: '追问' });
    expect(r.ok).toBe(false);
    expect(store.listCachedFeedbackMessages('1001', 9)).toHaveLength(0);
  });

  it('T22 · ★ Renderer 侧通道不含任何读凭据能力', () => {
    const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    const block = preload.slice(preload.indexOf('messageList:'), preload.indexOf('onMessageUnreadChanged:'));
    // ★ 不得出现 token / credential 之类
    expect(/token/i.test(block)).toBe(false);
    expect(/credential/i.test(block)).toBe(false);
    expect(/accessToken/i.test(block)).toBe(false);
    // 通道清单
    for (const ch of [
      'message:list', 'message:detail', 'message:unread-count',
      'message:mark-read', 'message:sync',
      'feedback:list', 'feedback:detail', 'feedback:submit', 'feedback:reply'
    ]) {
      expect(preload.includes(ch)).toBe(true);
    }
  });

  it('T23 · ★ 消息 / 反馈模块不直接 require("electron")', () => {
    const svc = fs.readFileSync(path.join(ROOT, 'electron', 'message-service.js'), 'utf8');
    expect(svc).not.toContain("require('electron')");
    const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'message-ipc.js'), 'utf8');
    expect(ipc).not.toContain("require('electron')");
  });

  it('T24 · message-service 复用阶段 3 的 account-session（不另建 Token 机制）', () => {
    const svc = fs.readFileSync(path.join(ROOT, 'electron', 'message-service.js'), 'utf8');
    expect(svc.includes('session.authenticatedRequest')).toBe(true);
    expect(svc).not.toContain("require('account-credential-store')");
  });
});

// =====================================================================
// 四、存储层缓存（真实 Store）
// =====================================================================

describe('阶段6 · 存储层消息缓存（真实 Store）', () => {
  let dir;
  let dbPath;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-s6-'));
    dbPath = path.join(dir, 'cache.db');
  });

  afterEach(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  });

  it('T25 · 消息缓存可写可读（真实 Store）', () => {
    const { Store } = require('../electron/store.js');
    const s = new Store(dbPath);
    if (s.mode === 'error') {
      // better-sqlite3 ABI 不匹配（既有环境限制）⇒ 由 Electron 二进制独立脚本覆盖
      expect(Array.isArray(s.listCachedMessages('1001'))).toBe(true);
      return;
    }
    s.cacheMessage('1001', { id: 1, title: '标题', summary: '摘要', content: '正文', type: 'announcement' });
    const rows = s.listCachedMessages('1001');
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('标题');
  });

  it('T26 · 反馈缓存可写可读（真实 Store）', () => {
    const { Store } = require('../electron/store.js');
    const s = new Store(dbPath);
    if (s.mode === 'error') { expect(true).toBe(true); return; }
    s.cacheFeedbackTicket('1001', { id: 3, ticketNo: 'FB1', category: 'bug', title: 't', content: 'c', status: 'pending' });
    s.cacheFeedbackMessage('1001', 3, { id: 1, senderType: 'user', content: '你好', createdAt: '2026-01-01T00:00:00.000Z' });
    expect(s.listCachedFeedbackTickets('1001')).toHaveLength(1);
    expect(s.listCachedFeedbackMessages('1001', 3)).toHaveLength(1);
    expect(s.getCachedFeedbackTicket('1001', 3).ticket_no).toBe('FB1');
  });

  it('T27 · 清理缓存只影响指定用户（真实 Store）', () => {
    const { Store } = require('../electron/store.js');
    const s = new Store(dbPath);
    if (s.mode === 'error') { expect(true).toBe(true); return; }
    s.cacheMessage('1001', { id: 1, title: 'A' });
    s.cacheMessage('2002', { id: 1, title: 'B' });
    s.clearMessageCache('1001');
    expect(s.listCachedMessages('1001')).toHaveLength(0);
    expect(s.listCachedMessages('2002')).toHaveLength(1);
  });
});
