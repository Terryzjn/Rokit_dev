'use strict';
// Rokit · 消息通知与用户反馈 IPC 注册
//
// ═══ 任务 ═══
// 任务 ROKIT-STAGE6-MESSAGE-FEEDBACK-001 §四.2。
//
// ═══ 安全边界 ═══
//   Renderer **只能**表达意图与读取展示数据：
//     · message:list          消息列表（★ 离线时读本地缓存）
//     · message:detail        消息详情
//     · message:unread-count  未读数量
//     · message:mark-read     标记已读（单条 / 全部）
//     · message:sync          手动触发同步
//     · feedback:list         我的反馈列表（★ 离线时读本地缓存）
//     · feedback:detail       反馈详情（★ 离线时读本地缓存）
//     · feedback:submit       提交反馈（需联网）
//     · feedback:reply        追问（需联网）
//
//   Renderer **不能**：
//     · 拿到任何账号 Token（**没有**任何 load 类通道）
//     · 访问他人消息 / 反馈（服务端按会话用户过滤）
//     · 直接读写本地缓存表（缓存读写只在 Main 内）
//
// ═══ 离线行为（基线 §9.4）═══
//   · 读类操作：**优先**读本地缓存（离线可用），有网络时再补一次同步。
//   · 写类操作（提交反馈 / 追问 / 标记已读）：**必须联网**；
//     失败时如实回报失败，**绝不**把未成功的提交显示为成功。

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {object} deps
 * @param {object} deps.service  message-service 模块
 * @param {object} deps.store    store 模块（本地缓存）
 * @param {function} [deps.notifyRenderer] 通知 Renderer 的回调
 */
function registerMessageIpc(ipcMain, deps) {
  deps = deps || {};
  const service = deps.service;
  const store = deps.store;
  const notifyRenderer = typeof deps.notifyRenderer === 'function' ? deps.notifyRenderer : function () {};

  /** 当前登录用户 ID（未登录为空串）。 */
  function currentUserId() {
    try {
      const uid = service.currentUser();
      return uid || '';
    } catch (e) {
      return '';
    }
  }

  /** 未登录时的统一返回。 */
  function notLoggedIn() {
    return {
      ok: false,
      code: 'NOT_LOGGED_IN',
      message: '请先登录 Rokit 账号后再查看消息与反馈。',
      items: [],
      total: 0
    };
  }

  // ---- 消息 ----

  /** 消息列表（离线可用：读本地缓存；在线时先同步一次）。 */
  ipcMain.handle('message:list', async (_e, payload) => {
    const uid = currentUserId();
    if (!uid) return notLoggedIn();
    const p = payload || {};

    // 先尝试同步（失败不阻塞 —— 仍然返回本地缓存）
    let syncError = '';
    try {
      const r = await service.syncOnce();
      if (!r.ok && r.reason && r.reason !== 'in-flight') {
        syncError = String(r.message || r.reason || '');
      }
    } catch (e) {
      syncError = String((e && e.message) || e);
    }

    const cached = store.listCachedMessages(uid);
    const onlyUnread = !!p.onlyUnread;
    const filtered = onlyUnread ? cached.filter(m => !m.read_at) : cached;

    return {
      ok: true,
      items: filtered.map(m => ({
        id: Number(m.message_id),
        title: String(m.title || ''),
        summary: String(m.summary || ''),
        content: String(m.content || ''),
        type: String(m.type || ''),
        publishedAt: String(m.published_at || ''),
        readAt: String(m.read_at || ''),
        isRead: !!m.read_at
      })),
      total: filtered.length,
      // ★ 同步失败时如实回报（Renderer 据此提示「同步失败，正在显示本地缓存」）
      syncError: syncError,
      offline: !!syncError
    };
  });

  /** 消息详情。 */
  ipcMain.handle('message:detail', async (_e, payload) => {
    const uid = currentUserId();
    if (!uid) return notLoggedIn();
    const id = Number(payload && payload.id);
    const cached = store.listCachedMessages(uid).filter(m => Number(m.message_id) === id)[0];
    if (!cached) {
      return { ok: false, code: 'NOT_FOUND', message: '消息不存在或尚未同步。' };
    }
    return {
      ok: true,
      item: {
        id: Number(cached.message_id),
        title: String(cached.title || ''),
        summary: String(cached.summary || ''),
        content: String(cached.content || ''),
        type: String(cached.type || ''),
        publishedAt: String(cached.published_at || ''),
        readAt: String(cached.read_at || ''),
        isRead: !!cached.read_at
      }
    };
  });

  /** 未读数量。 */
  ipcMain.handle('message:unread-count', async (_e) => {
    const uid = currentUserId();
    if (!uid) return { ok: true, unreadCount: 0 };
    const cached = store.listCachedMessages(uid);
    const unread = cached.filter(m => !m.read_at).length;
    return { ok: true, unreadCount: unread };
  });

  /** 标记已读（messageIds 为空 = 全部）。 */
  ipcMain.handle('message:mark-read', async (_e, payload) => {
    const uid = currentUserId();
    if (!uid) return { ok: false, code: 'NOT_LOGGED_IN', message: '请先登录 Rokit 账号。' };
    const ids = Array.isArray(payload && payload.messageIds)
      ? payload.messageIds.map(Number).filter(Number.isFinite)
      : [];

    // 1) 本地立即标记（离线也能看到已读状态）
    const cached = store.listCachedMessages(uid);
    for (const m of cached) {
      if (ids.length === 0 || ids.indexOf(Number(m.message_id)) >= 0) {
        if (!m.read_at) {
          store.cacheMessage(uid, {
            id: Number(m.message_id),
            title: m.title,
            summary: m.summary,
            content: m.content,
            type: m.type,
            publishedAt: m.published_at,
            readAt: new Date().toISOString()
          });
        }
      }
    }

    // 2) 同步到服务端（需联网；失败不视为本地失败 —— 本地已标记）
    let serverSynced = false;
    let syncError = '';
    try {
      const res = await service.request('/messages/read', {
        method: 'POST',
        body: { messageIds: ids }
      });
      serverSynced = !!res.ok;
      if (!res.ok) syncError = String(res.message || res.code || '');
    } catch (e) {
      syncError = String((e && e.message) || e);
    }

    const unreadCount = store.listCachedMessages(uid).filter(m => !m.read_at).length;
    notifyRenderer('message:unread-changed', { unreadCount: unreadCount });
    return { ok: true, unreadCount: unreadCount, serverSynced: serverSynced, syncError: syncError };
  });

  /** 手动触发同步。 */
  ipcMain.handle('message:sync', async () => {
    const uid = currentUserId();
    if (!uid) return { ok: false, code: 'NOT_LOGGED_IN', message: '请先登录 Rokit 账号。' };
    const r = await service.syncOnce();
    const unreadCount = store.listCachedMessages(uid).filter(m => !m.read_at).length;
    if (r.ok) notifyRenderer('message:unread-changed', { unreadCount: unreadCount });
    return Object.assign({}, r, { unreadCount: unreadCount });
  });

  // ---- 反馈 ----

  /** 我的反馈列表（离线可用）。 */
  ipcMain.handle('feedback:list', async (_e, payload) => {
    const uid = currentUserId();
    if (!uid) return notLoggedIn();
    const p = payload || {};

    let syncError = '';
    try {
      const r = await service.syncOnce();
      if (!r.ok && r.reason && r.reason !== 'in-flight') {
        syncError = String(r.message || r.reason || '');
      }
    } catch (e) {
      syncError = String((e && e.message) || e);
    }

    let cached = store.listCachedFeedbackTickets(uid);
    if (p.status) {
      cached = cached.filter(t => String(t.status || '') === String(p.status));
    }

    return {
      ok: true,
      items: cached.map(t => ({
        id: Number(t.ticket_id),
        ticketNo: String(t.ticket_no || ''),
        category: String(t.category || ''),
        title: String(t.title || ''),
        status: String(t.status || ''),
        lastReplyAt: String(t.last_reply_at || ''),
        messageCount: Number(t.message_count || 0),
        unreadReplyCount: Number(t.unread_reply_count || 0),
        createdAt: String(t.created_at || ''),
        updatedAt: String(t.updated_at || '')
      })),
      total: cached.length,
      syncError: syncError,
      offline: !!syncError
    };
  });

  /** 反馈详情（含沟通记录；离线可用）。 */
  ipcMain.handle('feedback:detail', async (_e, payload) => {
    const uid = currentUserId();
    if (!uid) return notLoggedIn();
    const id = Number(payload && payload.id);

    let syncError = '';
    // 在线时先拉最新详情；失败则回落到本地缓存
    try {
      const res = await service.request('/feedback/' + encodeURIComponent(id));
      if (res.ok && res.data) {
        store.cacheFeedbackTicket(uid, res.data);
        if (Array.isArray(res.data.messages)) {
          // ★ store.cacheFeedbackMessage 期望 camelCase（senderType）——
          //   服务端返回的也是 camelCase，这里**原样**传入即可。
          for (const m of res.data.messages) store.cacheFeedbackMessage(uid, id, m);
        }
      } else if (!res.ok) {
        syncError = String(res.message || res.code || '');
      }
    } catch (e) {
      syncError = String((e && e.message) || e);
    }

    const ticket = store.getCachedFeedbackTicket(uid, id);
    if (!ticket) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: syncError ? ('反馈详情尚未同步到本地（' + syncError + '）') : '反馈不存在。'
      };
    }
    const msgs = store.listCachedFeedbackMessages(uid, id);
    return {
      ok: true,
      item: {
        id: Number(ticket.ticket_id),
        ticketNo: String(ticket.ticket_no || ''),
        category: String(ticket.category || ''),
        title: String(ticket.title || ''),
        content: String(ticket.content || ''),
        status: String(ticket.status || ''),
        lastReplyAt: String(ticket.last_reply_at || ''),
        messageCount: Number(ticket.message_count || 0),
        unreadReplyCount: Number(ticket.unread_reply_count || 0),
        createdAt: String(ticket.created_at || ''),
        updatedAt: String(ticket.updated_at || ''),
        messages: msgs.map(m => ({
          id: Number(m.message_id),
          senderType: String(m.sender_type || ''),
          content: String(m.content || ''),
          readAt: String(m.read_at || ''),
          createdAt: String(m.created_at || '')
        }))
      },
      syncError: syncError,
      offline: !!syncError
    };
  });

  /** 提交反馈（需联网；失败如实回报）。 */
  ipcMain.handle('feedback:submit', async (_e, payload) => {
    const uid = currentUserId();
    if (!uid) return { ok: false, code: 'NOT_LOGGED_IN', message: '请先登录 Rokit 账号后再提交反馈。' };
    const p = payload || {};
    const res = await service.request('/feedback', {
      method: 'POST',
      body: {
        category: String(p.category || 'other'),
        title: String(p.title || ''),
        content: String(p.content || '')
      }
    });
    if (!res.ok) {
      // ★ 未成功提交 ⇒ 如实回报失败，**绝不**显示为已提交
      return {
        ok: false,
        code: res.code || 'SUBMIT_FAILED',
        kind: res.kind || '',
        message: res.message || '反馈提交失败，请稍后重试。',
        retryable: res.kind === 'network' || res.kind === 'timeout' || res.kind === 'server'
      };
    }
    // 成功后写入本地缓存（离线也能看到自己刚提交的）
    if (res.data) store.cacheFeedbackTicket(uid, res.data);
    return { ok: true, item: res.data };
  });

  /** 追问（需联网；失败如实回报）。 */
  ipcMain.handle('feedback:reply', async (_e, payload) => {
    const uid = currentUserId();
    if (!uid) return { ok: false, code: 'NOT_LOGGED_IN', message: '请先登录 Rokit 账号后再追问。' };
    const p = payload || {};
    const id = Number(p.id);
    const res = await service.request('/feedback/' + encodeURIComponent(id) + '/reply', {
      method: 'POST',
      body: { content: String(p.content || '') }
    });
    if (!res.ok) {
      return {
        ok: false,
        code: res.code || 'REPLY_FAILED',
        kind: res.kind || '',
        message: res.message || '回复失败，请稍后重试。',
        retryable: res.kind === 'network' || res.kind === 'timeout' || res.kind === 'server'
      };
    }
    if (res.data) {
      store.cacheFeedbackMessage(uid, id, {
        id: res.data.id,
        senderType: 'user',
        content: String(p.content || ''),
        createdAt: res.data.createdAt || new Date().toISOString()
      });
    }
    return { ok: true, item: res.data };
  });
}

module.exports = { registerMessageIpc };
