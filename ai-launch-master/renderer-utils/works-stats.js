// Rokit · 「我的作品」GitHub / YouTube 统计刷新（第三阶段：后台异步 + 无感更新）
// 归档内容：refreshWorksGithubStats 的**调度**、TTL 缓存、推送消费 applyUpdates 与局部 DOM 刷新。
//
// 加载方式：普通 <script>，在 index.html 主 IIFE 之前加载；不引入 ESM / 构建工具。
// 依赖注入：由主 IIFE 调用 create(deps) 传入 state、findWork、ytViewsText、githubStatText、toast；
//           api/document 默认取 window，测试可显式注入。
// 入口：index.html 保留 window.refreshWorksGithubStats 与 window.__ghs 兼容桥，
//       并新增 worksStats.applyUpdates 作为主进程推送（'works:stats-updated'）的消费端。
//
// ★ 核心约束（ROKIT-PRODUCT-METRICS-BACKGROUND-REFRESH-001）：
//   渲染层**绝不 await 网络**。refreshWorksGithubStats 是**调度器**：同步算出需要刷新的作品，
//   发出 IPC 后立即返回；结果由主进程后台执行完再通过 webContents.send 推回来。
//   卡片**不再**加含 pointer-events:none 的 ghs-loading（改用非阻断的 ghs-pending）。
(function (root) {
  'use strict';

  function create(deps) {
    deps = deps || {};
    var state = deps.state;
    var findWork = deps.findWork;
    var ytViewsText = deps.ytViewsText;
    // 三栏显示规则的**唯一**实现由 index.html 注入（避免渲染层出现第二份副本而漂移）。
    var githubStatText = deps.githubStatText;
    var toast = deps.toast;
    var doc = deps.document || root.document;
    // 主 IIFE 的 window.api 在调用时仍可用；测试可注入 deps.api。
    function getApi() { return deps.api || root.api; }

    // YouTube 播放量缓存有效期：6 小时（保留既有策略）
    var YT_CACHE_TTL = 6*3600*1000;
    // GitHub Star / 下载缓存有效期：1 小时（新增）。
    //   时间戳保存在渲染层内存字段 w.githubUpdatedAt（**不落库** —— electron/store.js 不在授权范围）。
    //   代价：每次启动应用后的首次进入会拉一次 GitHub，之后 1 小时内不再重复。
    var GITHUB_CACHE_TTL = 60*60*1000;

    var __ghs = {
      isRefreshing: false,      // 「后台批次在途」标志（仅用于按钮/非阻断视觉反馈，**不再**用来丢弃请求）
      worksFirstLoaded: false, // 兼容字段：保留给外部读取，不再作为「仅一次」门闩
      lastRefreshAt: 0,
      lastScheduledAt: 0,
      scheduledCount: 0,
      appliedCount: 0
    };

    // 作品是否带 GitHub 链接 —— 判定语义**必须**与主进程 main.js 的 targets 过滤保持一致：
    //   main.js: `typeof w.url === 'string' && /github\.com/i.test(w.url)`
    // 两边任一侧改动都必须同步另一侧（见 index.html 的 hasGithubLink 注释）。
    function hasGithubLink(w) {
      return !!(w && typeof w.url === 'string' && /github\.com/i.test(w.url));
    }

    function hasYoutubeLink(w) {
      return !!(w.yt_url && String(w.yt_url).trim()) || /(?:youtube\.com|youtu\.be)/i.test(String(w.url || ''));
    }

    // GitHub 是否需要刷新：force / 无时间戳 / 超过 1h TTL
    function wantsGithub(w, force, nowTs) {
      if (!hasGithubLink(w)) return false;
      if (force) return true;
      var ts = Number(w.githubUpdatedAt) || 0;
      if (!ts) return true;
      return (nowTs - ts) > GITHUB_CACHE_TTL;
    }

    // YouTube 是否需要刷新：force / 无缓存 / 超过 6h TTL（与改造前完全一致）
    function wantsYoutube(w, force, nowTs) {
      if (!hasYoutubeLink(w)) return false;
      if (force) return true;
      if (w.yt_views == null) return true;
      var ts = w.yt_updated_at ? new Date(w.yt_updated_at).getTime() : 0;
      if (!ts || (nowTs - ts) > YT_CACHE_TTL) return true;
      return false;
    }

    // 局部刷新单张卡片的三栏数字（与 renderWorks / 悬停预览共用同一套 helper）
    function renderCardNumbers(w) {
      if (!w) return;
      var card = doc.querySelector('[data-work-id="' + w.id + '"]');
      if (!card) return;
      var boxes = card.querySelectorAll('.wm .wv b');
      if (boxes[0] && typeof githubStatText === 'function') boxes[0].textContent = githubStatText(w, 'star');
      if (boxes[1] && typeof githubStatText === 'function') boxes[1].textContent = githubStatText(w, 'dl');
      if (boxes[2]) boxes[2].textContent = ytViewsText(w);
    }

    // 后台刷新中：只做**非阻断**视觉反馈（ghs-pending 仅降数字透明度，无 pointer-events:none）
    function markPending(on) {
      if (on) {
        doc.querySelectorAll('.wcard:not(.wsample)').forEach(function (c) { c.classList.add('ghs-pending'); });
      } else {
        doc.querySelectorAll('.wcard.ghs-pending').forEach(function (c) { c.classList.remove('ghs-pending'); });
      }
    }

    function setButtonBusy(on) {
      var btn = doc.getElementById('refreshWorksBtn');
      if (!btn) return;
      btn.disabled = !!on;
      btn.textContent = on ? '↻ 刷新中...' : '↻ 刷新';
    }

    function finish() {
      __ghs.isRefreshing = false;
      setButtonBusy(false);
      markPending(false);
    }

    // 主进程推送消费端：更新 state + 局部刷新 DOM。
    //   - 失败**绝不清零**历史数据（只有 typeof === 'number' 才回写）。
    //   - 单作品失败不影响其他作品（逐条独立处理）。
    //   - 卡片不在当前 DOM（用户已切页）→ 只更新 state，不报错，下次 renderWorks 自然带上新值。
    function applyUpdates(updates, meta) {
      updates = Array.isArray(updates) ? updates : [];
      meta = meta || {};
      var updated = 0, failed = 0;
      var firstFailDetail = null;
      var ytNoKey = false, ytOkCount = 0, ytFailCount = 0;

      updates.forEach(function (u) {
        if (!u || !u.id) return;
        var w = findWork(u.id);
        if (!w) return;
        // YouTube 播放量（与 GitHub 字段完全独立；失败保留旧缓存，绝不显示 0）
        if (typeof u.yt_views === 'number') {
          w.yt_views = u.yt_views;
          w.yt_updated_at = u.yt_updated_at || new Date().toISOString();
          ytOkCount++;
          try { getApi().saveWork({ id: w.id, yt_views: w.yt_views, yt_updated_at: w.yt_updated_at }).catch(function () {}); } catch (_e) {}
        } else if (u.yt_views_error) {
          ytFailCount++;
          try { console.warn('[YouTubeStats]', w.name || w.id, 'views failed:', u.yt_views_error, 'reason=' + (u.yt_reason || '?'), 'http=' + (u.yt_http_status == null ? '-' : u.yt_http_status)); } catch (_e) {}
          if (u.yt_reason === 'no-auth') ytNoKey = true;
        }
        if (u.ytOnly) return; // 仅 YouTube 更新的条目不参与 GitHub 成败计数
        if (u.ok) {
          var changed = false;
          if (typeof u.stars === 'number') { w.star = u.stars; changed = true; }
          if (typeof u.downloads === 'number') { w.dl = u.downloads; changed = true; }
          if (typeof u.visitors === 'number') { w.visitors = u.visitors; changed = true; }
          if (u.full_name) w.githubFullName = u.full_name;
          w.githubUpdatedAt = Date.now();
          // 三列至少一列成功就算「更新」，前端按字段 saveWork 双保险（主进程已落库）
          var persist = { id: w.id };
          if (typeof u.stars === 'number') persist.star = u.stars;
          if (typeof u.downloads === 'number') persist.dl = u.downloads;
          if (typeof u.visitors === 'number') persist.visitors = u.visitors;
          try { getApi().saveWork(persist).catch(function () {}); } catch (_e) {}
          if (changed) updated++; else failed++;
          if (u.stars_error)    try { console.warn('[GitHubStats]', w.name || w.id, 'stars failed:', u.stars_error); } catch (_e) {}
          if (u.downloads_error) try { console.warn('[GitHubStats]', w.name || w.id, 'downloads failed:', u.downloads_error); } catch (_e) {}
          if (u.visitors_error)  try { console.warn('[GitHubStats]', w.name || w.id, 'visitors failed:', u.visitors_error); } catch (_e) {}
        } else {
          // 全部失败：保留旧数据，绝不写 0
          failed++;
          try { console.warn('[GitHubStats]', w.name || w.id, 'Star 拉取失败：', u.error, 'kind=' + (u.kind || '?'), 'code=' + (u.code || '-'), 'http=' + (u.status == null ? '-' : u.status)); } catch (_e) {}
          if (!firstFailDetail) {
            var kindLabel = {
              'http': 'HTTP 状态异常',
              'network': '网络/连接错误',
              'timeout': '请求超时（9s）',
              'parse': '响应解析失败',
              'no-field': 'GitHub 响应缺字段'
            }[u.kind] || ('未知 (' + (u.kind || '?') + ')');
            firstFailDetail = {
              workName: w.name || w.id || '',
              kind: kindLabel,
              http: u.status,
              code: u.code,
              gh_message: u.gh_message,
              errorName: u.errorName,
              raw: u.error
            };
          }
        }
      });

      __ghs.lastRefreshAt = Date.now();
      __ghs.appliedCount++;
      // 局部刷新每个真实作品卡片上的 Star / 下载 / 播放 三栏（其它字段保留）
      (state.works || []).filter(function (w) { return w && !w.isSample; }).forEach(renderCardNumbers);
      finish();

      // YouTube 播放量结果提示（独立于 GitHub 提示；失败已保留旧缓存）
      if (ytNoKey) {
        try { toast('YouTube 未授权，播放量未更新；请到「推广渠道」完成 YouTube 授权', 'warn', 4200); } catch (_e) {}
      } else if (ytFailCount && !ytOkCount && !updated && !failed) {
        try { toast('YouTube 播放量获取失败，已保留上次数据', 'warn', 3000); } catch (_e) {}
      }
      if (updated && !failed)      try { toast('GitHub 数据刷新完成', 'ok', 1800); } catch (_e) {}
      else if (updated && failed)  try { toast('部分 GitHub 数据刷新失败（' + failed + ' 个保留旧数据）', 'warn', 2600); } catch (_e) {}
      else if (firstFailDetail) {
        try {
          var parts = [];
          parts.push('GitHub Star 失败');
          if (firstFailDetail.workName) parts.push('（' + firstFailDetail.workName + '）');
          parts.push('：');
          parts.push(firstFailDetail.kind || '未知原因');
          if (firstFailDetail.http != null) parts.push('· HTTP ' + firstFailDetail.http);
          if (firstFailDetail.code) parts.push('· ' + firstFailDetail.code);
          if (firstFailDetail.gh_message) parts.push('· GitHub: ' + firstFailDetail.gh_message);
          else if (firstFailDetail.raw) parts.push('· ' + firstFailDetail.raw);
          toast(parts.join(' '), true, 4500);
        } catch (_e) {}
      }
      else                        try { toast('GitHub 刷新失败，已保留旧数据', 'warn', 2600); } catch (_e) {}
    }

    // 调度器：**同步返回，绝不 await 网络**。
    //   返回值 = 「调度 IPC 的应答」promise（主进程立即回 { ok, scheduled }，不含网络耗时），
    //   真实统计结果通过 'works:stats-updated' 推送回来，由 applyUpdates 消费。
    //   调用方（index.html 的 route('works') / 「↻ 刷新」按钮）不需要 await。
    function refreshWorksGithubStats(opts) {
      var force = !!(opts && opts.force); // 手动点「↻ 刷新」= true；进入页面自动触发 = false（走 TTL）
      var real = (state.works || []).filter(function (w) { return w && !w.isSample; });
      if (!real.length) {
        try { toast('还没有真实作品，先点「+ 登记新作品」', 'warn'); } catch (_e) {}
        return Promise.resolve();
      }

      var api = getApi();
      if (!api || typeof api.scheduleStatsRefresh !== 'function') {
        // 旧版 preload 没有后台调度桥：不阻塞、不降级为同步等待，直接如实告知。
        try { console.warn('[GitHubStats] api.scheduleStatsRefresh unavailable, background refresh skipped'); } catch (_e) {}
        try { toast('后台刷新不可用（preload 版本过旧），请重启应用', 'warn', 3000); } catch (_e) {}
        return Promise.resolve();
      }

      var nowTs = Date.now();
      var payload = real.map(function (w) {
        return {
          id: w.id,
          url: w.url || '',
          yt_url: w.yt_url || '',
          name: w.name || '',
          wantGh: wantsGithub(w, force, nowTs),
          wantYt: wantsYoutube(w, force, nowTs)
        };
      });

      // TTL 生效：这一批没有任何作品需要刷新 → 一个请求都不发（§四.1 避免每次进入页面都重复请求）
      var anyWanted = payload.some(function (p) { return p.wantGh || p.wantYt; });
      if (!anyWanted) {
        __ghs.lastRefreshAt = nowTs;
        return Promise.resolve();
      }

      __ghs.isRefreshing = true;
      __ghs.lastScheduledAt = nowTs;
      __ghs.scheduledCount++;
      setButtonBusy(true);
      markPending(true);

      var ack;
      try {
        ack = api.scheduleStatsRefresh({ works: payload, force: force });
      } catch (e) {
        var msg0 = String((e && e.message) || e);
        try { console.warn('[GitHubStats] unexpected error:', msg0); } catch (_e) {}
        try { toast('GitHub 刷新异常：' + msg0, 'warn', 3000); } catch (_e) {}
        finish();
        return Promise.resolve();
      }

      // 只等「调度应答」（毫秒级），**不等网络**。结果走推送。
      return Promise.resolve(ack).then(function (res) {
        if (res && res.ok === false) {
          var em = res.error || 'IPC 调用失败';
          try { console.warn('[GitHubStats] IPC failed:', em); } catch (_e) {}
          try { toast('GitHub 刷新失败：' + em, 'warn', 3000); } catch (_e) {}
          finish();
          return;
        }
        // 主进程判定全部被去重/防抖跳过 → 本次调用没有任何在途批次，立即恢复 UI
        if (res && res.scheduled === false) finish();
      }, function (e) {
        var msg = String((e && e.message) || e);
        try { console.warn('[GitHubStats] unexpected error:', msg); } catch (_e) {}
        try { toast('GitHub 刷新异常：' + msg, 'warn', 3000); } catch (_e) {}
        finish();
      });
    }

    return { refresh: refreshWorksGithubStats, applyUpdates: applyUpdates, ghs: __ghs };
  }

  root.RokitWorksStats = { create: create };
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
