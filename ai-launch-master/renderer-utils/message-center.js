/* Rokit · 消息通知中心（Renderer 侧）
 *
 * 任务 ROKIT-STAGE6-MESSAGE-FEEDBACK-001 §三.1 / §三.3。
 *
 * 设计要点：
 *   1. **Renderer 不持有任何 Token** —— 所有数据都经 window.api.message* /
 *      window.api.feedback* 发往 Electron Main；本文件只负责渲染与交互。
 *   2. **不新增一级导航** —— 消息中心是内部路由（data-route="messages"），
 *      入口是顶栏「设置」旁的铃铛（基线 §9.1）。
 *   3. **三个分类**：系统通知 / 我的反馈 / 管理员回复
 *      （基线 §9.2 的「系统通知 / 我的反馈 / 回复消息」）。
 *   4. **离线可浏览**：Main 侧读本地缓存；同步失败时显示缓存 + 明确提示。
 *   5. 所有服务端文案一律用 textContent 写入，**绝不**拼进 innerHTML
 *      （通知 / 反馈内容是用户或管理员输入，必须防 XSS）。
 */
(function () {
  'use strict';

  // ---- 面板内部状态（**不含任何凭据**）----
  var mc = {
    tab: 'system',          // system | feedback | reply
    messages: [],
    tickets: [],
    detail: null,           // 当前详情（消息或反馈）
    detailKind: '',         // 'message' | 'feedback'
    unreadCount: 0,
    loading: false,
    syncError: '',
    offline: false,
    submitted: false
  };

  var CATEGORY_LABELS = {
    bug: '问题反馈',
    feature: '功能建议',
    consult: '使用咨询',
    other: '其他'
  };

  var STATUS_LABELS = {
    pending: { text: '待处理', type: 'warn' },
    processing: { text: '处理中', type: 'info' },
    resolved: { text: '已解决', type: 'ok' },
    closed: { text: '已关闭', type: 'muted' }
  };

  var MESSAGE_TYPE_LABELS = {
    announcement: '系统公告',
    maintenance: '维护通知',
    version: '版本更新',
    important: '重要通知'
  };

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  /** 统一提示条（textContent，绝不 innerHTML）。 */
  function setHint(id, text, kind) {
    var e = $(id);
    if (!e) return;
    e.textContent = text == null ? '' : String(text);
    e.className = 'mc-hint' + (kind ? ' ' + kind : '');
    e.style.display = (text == null || text === '') ? 'none' : '';
  }

  function formatTime(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso);
      function p(n) { return n < 10 ? ('0' + n) : String(n); }
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
        ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) {
      return String(iso);
    }
  }

  // ---- 铃铛徽章 ----

  /**
   * 更新铃铛未读徽章。
   * ★ 没有未读消息时**不显示数字**（只保留可点击的铃铛）。
   */
  function updateBadge(count) {
    mc.unreadCount = Number(count || 0);
    var badge = $('msgBadge');
    if (!badge) return;
    if (mc.unreadCount > 0) {
      badge.textContent = mc.unreadCount > 99 ? '99+' : String(mc.unreadCount);
      badge.style.display = '';
      badge.setAttribute('aria-label', mc.unreadCount + ' 条未读消息');
    } else {
      badge.textContent = '';
      badge.style.display = 'none';
      badge.removeAttribute('aria-label');
    }
  }

  // ---- 标签页 ----

  function setTab(tab) {
    mc.tab = tab;
    var tabs = document.querySelectorAll('#msgTabs .mc-tab');
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      t.className = 'mc-tab' + (t.getAttribute('data-tab') === tab ? ' on' : '');
    }
    render();
  }

  // ---- 渲染 ----

  function render() {
    renderList();
    renderDetail();
    var tabs = document.querySelectorAll('#msgTabs .mc-tab');
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      var key = t.getAttribute('data-tab');
      var n = 0;
      if (key === 'system') n = mc.messages.filter(function (m) { return !m.isRead; }).length;
      if (key === 'feedback') {
        n = mc.tickets.filter(function (x) { return Number(x.unreadReplyCount || 0) > 0; }).length;
      }
      var badge = t.querySelector('.mc-tab-badge');
      if (badge) {
        if (n > 0) { badge.textContent = String(n); badge.style.display = ''; }
        else { badge.textContent = ''; badge.style.display = 'none'; }
      }
    }
  }

  function renderList() {
    var box = $('msgList');
    if (!box) return;
    box.textContent = '';

    if (mc.loading) {
      box.appendChild(el('div', 'mc-empty', '正在加载…'));
      return;
    }

    if (mc.tab === 'system') {
      if (!mc.messages.length) {
        box.appendChild(el('div', 'mc-empty', '暂无系统通知'));
        return;
      }
      for (var i = 0; i < mc.messages.length; i++) {
        box.appendChild(renderMessageRow(mc.messages[i]));
      }
      return;
    }

    // 我的反馈 / 管理员回复（同一个数据源，按是否有未读回复区分展示）
    var items = mc.tickets;
    if (!items.length) {
      box.appendChild(el('div', 'mc-empty', '暂无反馈记录'));
      return;
    }
    for (var j = 0; j < items.length; j++) {
      var t = items[j];
      var hasUnread = Number(t.unreadReplyCount || 0) > 0;
      if (mc.tab === 'reply' && !hasUnread) continue;
      box.appendChild(renderTicketRow(t));
    }
    if (!box.childNodes.length) {
      box.appendChild(el('div', 'mc-empty', mc.tab === 'reply' ? '暂无新的管理员回复' : '暂无反馈记录'));
    }
  }

  function renderMessageRow(m) {
    var row = el('div', 'mc-row' + (m.isRead ? '' : ' unread'));
    row.setAttribute('data-id', String(m.id));
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');

    var head = el('div', 'mc-row-head');
    head.appendChild(el('span', 'mc-row-title', m.title || '(无标题)'));
    var tags = el('span', 'mc-row-tags');
    tags.appendChild(el('span', 'mc-tag ' + (m.isRead ? 'muted' : 'unread'),
      m.isRead ? '已读' : '未读'));
    if (MESSAGE_TYPE_LABELS[m.type]) {
      tags.appendChild(el('span', 'mc-tag info', MESSAGE_TYPE_LABELS[m.type]));
    }
    head.appendChild(tags);
    row.appendChild(head);

    if (m.summary) row.appendChild(el('div', 'mc-row-sum', m.summary));
    row.appendChild(el('div', 'mc-row-time', formatTime(m.publishedAt)));

    var open = function () { openMessage(m.id); };
    row.addEventListener('click', open);
    row.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
    return row;
  }

  function renderTicketRow(t) {
    var row = el('div', 'mc-row' + (Number(t.unreadReplyCount || 0) > 0 ? ' unread' : ''));
    row.setAttribute('data-id', String(t.id));
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');

    var head = el('div', 'mc-row-head');
    head.appendChild(el('span', 'mc-row-title', t.title || '(无标题)'));
    var tags = el('span', 'mc-row-tags');
    var st = STATUS_LABELS[t.status] || { text: t.status || '', type: 'muted' };
    tags.appendChild(el('span', 'mc-tag ' + st.type, st.text));
    tags.appendChild(el('span', 'mc-tag muted', CATEGORY_LABELS[t.category] || t.category || '其他'));
    if (Number(t.unreadReplyCount || 0) > 0) {
      tags.appendChild(el('span', 'mc-tag unread', t.unreadReplyCount + ' 条新回复'));
    }
    head.appendChild(tags);
    row.appendChild(head);

    row.appendChild(el('div', 'mc-row-sum', '编号 ' + (t.ticketNo || '—') + ' · ' + formatTime(t.updatedAt)));
    var open = function () { openFeedback(t.id); };
    row.addEventListener('click', open);
    row.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
    return row;
  }

  function renderDetail() {
    var box = $('msgDetail');
    if (!box) return;
    box.textContent = '';
    if (!mc.detail) {
      box.appendChild(el('div', 'mc-empty', '选择左侧的一条记录查看详情'));
      return;
    }
    if (mc.detailKind === 'message') {
      var m = mc.detail;
      box.appendChild(el('h3', 'mc-d-title', m.title || '(无标题)'));
      var meta = el('div', 'mc-d-meta');
      meta.appendChild(el('span', 'mc-tag ' + (m.isRead ? 'muted' : 'unread'), m.isRead ? '已读' : '未读'));
      if (MESSAGE_TYPE_LABELS[m.type]) meta.appendChild(el('span', 'mc-tag info', MESSAGE_TYPE_LABELS[m.type]));
      meta.appendChild(el('span', 'mc-d-time', formatTime(m.publishedAt)));
      box.appendChild(meta);
      box.appendChild(el('div', 'mc-d-body', m.content || m.summary || ''));
      if (!m.isRead) {
        var btn = el('button', 'btn sm', '标记为已读');
        btn.type = 'button';
        btn.addEventListener('click', function () { markRead(m.id); });
        box.appendChild(btn);
      }
      return;
    }

    // 反馈详情
    var t = mc.detail;
    box.appendChild(el('h3', 'mc-d-title', t.title || '(无标题)'));
    var meta2 = el('div', 'mc-d-meta');
    var st = STATUS_LABELS[t.status] || { text: t.status || '', type: 'muted' };
    meta2.appendChild(el('span', 'mc-tag ' + st.type, st.text));
    meta2.appendChild(el('span', 'mc-tag muted', CATEGORY_LABELS[t.category] || t.category || '其他'));
    meta2.appendChild(el('span', 'mc-d-time', '编号 ' + (t.ticketNo || '—') + ' · ' + formatTime(t.createdAt)));
    box.appendChild(meta2);

    var thread = el('div', 'mc-thread');
    var msgs = t.messages || [];
    for (var i = 0; i < msgs.length; i++) {
      var msg = msgs[i];
      var isAdmin = msg.senderType === 'admin';
      var bubble = el('div', 'mc-bubble ' + (isAdmin ? 'admin' : 'user'));
      bubble.appendChild(el('div', 'mc-bubble-who', isAdmin ? 'Rokit 客服' : '我'));
      bubble.appendChild(el('div', 'mc-bubble-text', msg.content || ''));
      bubble.appendChild(el('div', 'mc-bubble-time', formatTime(msg.createdAt)));
      thread.appendChild(bubble);
    }
    if (!msgs.length) thread.appendChild(el('div', 'mc-empty', '暂无沟通记录'));
    box.appendChild(thread);

    // 追问框
    var form = el('div', 'mc-reply');
    var ta = document.createElement('textarea');
    ta.className = 'mc-reply-input';
    ta.rows = 3;
    ta.placeholder = '继续补充说明…（需联网）';
    form.appendChild(ta);
    var actions = el('div', 'mc-reply-actions');
    var send = el('button', 'btn btn-primary sm', '发送追问');
    send.type = 'button';
    send.addEventListener('click', function () {
      submitReply(t.id, ta.value, send);
    });
    actions.appendChild(send);
    form.appendChild(actions);
    box.appendChild(form);
  }

  // ---- 数据操作 ----

  function loadMessages() {
    if (!window.api || typeof window.api.messageList !== 'function') {
      setHint('msgHint', '消息功能不可用（未接入账号服务）。', 'fail');
      return;
    }
    mc.loading = true;
    render();
    window.api.messageList({}).then(function (r) {
      mc.loading = false;
      if (!r || !r.ok) {
        mc.messages = [];
        setHint('msgHint', (r && r.message) || '消息加载失败。', 'fail');
        render();
        return;
      }
      mc.messages = r.items || [];
      mc.syncError = r.syncError || '';
      mc.offline = !!r.offline;
      if (mc.syncError) {
        setHint('msgHint', '同步失败（' + mc.syncError + '），当前显示本地缓存。', 'warn');
      } else {
        setHint('msgHint', '', '');
      }
      render();
    }).catch(function (e) {
      mc.loading = false;
      setHint('msgHint', '消息加载失败：' + String((e && e.message) || e), 'fail');
      render();
    });
  }

  function loadTickets() {
    if (!window.api || typeof window.api.feedbackList !== 'function') {
      setHint('msgHint', '反馈功能不可用（未接入账号服务）。', 'fail');
      return;
    }
    window.api.feedbackList({}).then(function (r) {
      if (!r || !r.ok) {
        mc.tickets = [];
        setHint('msgHint', (r && r.message) || '反馈加载失败。', 'fail');
        render();
        return;
      }
      mc.tickets = r.items || [];
      render();
    }).catch(function (e) {
      setHint('msgHint', '反馈加载失败：' + String((e && e.message) || e), 'fail');
    });
  }

  function openMessage(id) {
    if (!window.api || typeof window.api.messageDetail !== 'function') return;
    window.api.messageDetail({ id: id }).then(function (r) {
      if (!r || !r.ok || !r.item) {
        setHint('msgHint', (r && r.message) || '消息详情不可用。', 'fail');
        return;
      }
      mc.detail = r.item;
      mc.detailKind = 'message';
      render();
    }).catch(function (e) {
      setHint('msgHint', '消息详情加载失败：' + String((e && e.message) || e), 'fail');
    });
  }

  function openFeedback(id) {
    if (!window.api || typeof window.api.feedbackDetail !== 'function') return;
    window.api.feedbackDetail({ id: id }).then(function (r) {
      if (!r || !r.ok || !r.item) {
        setHint('msgHint', (r && r.message) || '反馈详情不可用。', 'fail');
        return;
      }
      mc.detail = r.item;
      mc.detailKind = 'feedback';
      render();
    }).catch(function (e) {
      setHint('msgHint', '反馈详情加载失败：' + String((e && e.message) || e), 'fail');
    });
  }

  function markRead(id) {
    if (!window.api || typeof window.api.messageMarkRead !== 'function') return;
    window.api.messageMarkRead({ messageIds: [id] }).then(function (r) {
      if (!r || !r.ok) {
        setHint('msgHint', (r && r.message) || '标记已读失败。', 'fail');
        return;
      }
      updateBadge(r.unreadCount);
      // 本地立即更新该条的已读状态
      for (var i = 0; i < mc.messages.length; i++) {
        if (Number(mc.messages[i].id) === Number(id)) {
          mc.messages[i].isRead = true;
          mc.messages[i].readAt = new Date().toISOString();
        }
      }
      if (mc.detail && mc.detailKind === 'message' && Number(mc.detail.id) === Number(id)) {
        mc.detail.isRead = true;
      }
      setHint('msgHint', r.syncError ? ('已在本机标记，但同步到服务器失败：' + r.syncError) : '', r.syncError ? 'warn' : '');
      render();
    }).catch(function (e) {
      setHint('msgHint', '标记已读失败：' + String((e && e.message) || e), 'fail');
    });
  }

  function markAllRead() {
    if (!window.api || typeof window.api.messageMarkRead !== 'function') return;
    window.api.messageMarkRead({ messageIds: [] }).then(function (r) {
      if (!r || !r.ok) {
        setHint('msgHint', (r && r.message) || '全部标记已读失败。', 'fail');
        return;
      }
      updateBadge(r.unreadCount);
      for (var i = 0; i < mc.messages.length; i++) {
        mc.messages[i].isRead = true;
      }
      if (mc.detail && mc.detailKind === 'message') mc.detail.isRead = true;
      setHint('msgHint', r.syncError ? ('已在本机标记，但同步到服务器失败：' + r.syncError) : '', r.syncError ? 'warn' : '');
      render();
    }).catch(function (e) {
      setHint('msgHint', '全部标记已读失败：' + String((e && e.message) || e), 'fail');
    });
  }

  function submitFeedback() {
    if (!window.api || typeof window.api.feedbackSubmit !== 'function') return;
    var category = ($('msgFbCategory') && $('msgFbCategory').value) || 'other';
    var title = ($('msgFbTitle') && $('msgFbTitle').value) || '';
    var content = ($('msgFbContent') && $('msgFbContent').value) || '';
    var btn = $('msgFbSubmit');
    if (!title.trim() || !content.trim()) {
      setHint('msgHint', '请填写反馈标题与内容。', 'warn');
      return;
    }
    if (btn) btn.disabled = true;
    setHint('msgHint', '正在提交…', '');
    window.api.feedbackSubmit({ category: category, title: title, content: content }).then(function (r) {
      if (btn) btn.disabled = false;
      if (!r || !r.ok) {
        // ★ 未成功提交 ⇒ 如实提示，**绝不**显示为已提交
        setHint('msgHint', '提交失败：' + ((r && r.message) || '未知错误') +
          (r && r.retryable ? '（网络或服务异常，可重试）' : ''), 'fail');
        return;
      }
      mc.submitted = true;
      setHint('msgHint', '反馈已提交，编号 ' + ((r.item && r.item.ticketNo) || ''), 'ok');
      var ti = $('msgFbTitle'); var ci = $('msgFbContent');
      if (ti) ti.value = '';
      if (ci) ci.value = '';
      loadTickets();
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      setHint('msgHint', '提交失败：' + String((e && e.message) || e), 'fail');
    });
  }

  function submitReply(ticketId, content, btn) {
    if (!window.api || typeof window.api.feedbackReply !== 'function') return;
    var text = String(content || '').trim();
    if (!text) {
      setHint('msgHint', '请输入回复内容。', 'warn');
      return;
    }
    if (btn) btn.disabled = true;
    window.api.feedbackReply({ id: ticketId, content: text }).then(function (r) {
      if (btn) btn.disabled = false;
      if (!r || !r.ok) {
        setHint('msgHint', '回复失败：' + ((r && r.message) || '未知错误') +
          (r && r.retryable ? '（网络或服务异常，可重试）' : ''), 'fail');
        return;
      }
      setHint('msgHint', '回复已发送。', 'ok');
      openFeedback(ticketId);
      loadTickets();
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      setHint('msgHint', '回复失败：' + String((e && e.message) || e), 'fail');
    });
  }

  // ---- 对外接口 ----

  /** 打开消息中心（由顶栏铃铛调用）。 */
  function open() {
    if (typeof window.go === 'function') {
      window.go('messages');
    }
    refresh();
  }

  /** 刷新当前分类的数据 + 未读数。 */
  function refresh() {
    loadMessages();
    loadTickets();
    if (window.api && typeof window.api.messageUnreadCount === 'function') {
      window.api.messageUnreadCount().then(function (r) {
        if (r && r.ok) updateBadge(r.unreadCount);
      }).catch(function () { /* ignore */ });
    }
  }

  /** 初始化：绑定事件 + 订阅未读数推送。 */
  function init() {
    var openBtn = $('msgBellBtn');
    if (openBtn) openBtn.addEventListener('click', open);

    var allBtn = $('msgMarkAllRead');
    if (allBtn) allBtn.addEventListener('click', markAllRead);

    var fbBtn = $('msgFbSubmit');
    if (fbBtn) fbBtn.addEventListener('click', submitFeedback);

    var tabs = document.querySelectorAll('#msgTabs .mc-tab');
    for (var i = 0; i < tabs.length; i++) {
      (function (t) {
        t.addEventListener('click', function () { setTab(t.getAttribute('data-tab')); });
      })(tabs[i]);
    }

    // 主进程推送未读数变化
    if (window.api && typeof window.api.onMessageUnreadChanged === 'function') {
      window.api.onMessageUnreadChanged(function (payload) {
        updateBadge(payload && payload.unreadCount);
      });
    }

    // 账号登录状态变化 ⇒ 刷新（登录后才有数据）
    if (window.api && typeof window.api.onAccountStatusChanged === 'function') {
      window.api.onAccountStatusChanged(function (view) {
        if (view && view.status === 'signed-in') {
          refresh();
        } else {
          mc.messages = [];
          mc.tickets = [];
          mc.detail = null;
          updateBadge(0);
          render();
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 暴露给顶栏铃铛与 go() 路由
  window.messageCenter = {
    open: open,
    refresh: refresh,
    setTab: setTab,
    updateBadge: updateBadge,
    getState: function () { return { tab: mc.tab, unreadCount: mc.unreadCount }; }
  };
})();
