/* Rokit · 设置页「统计与隐私」分区（阶段 7）
 *
 * 任务 ROKIT-STAGE7-OPERATIONS-STATISTICS-MANAGEMENT-001 §三.3 / §六。
 *
 * 设计要点：
 *   1. **默认关闭**：统计授权默认不开启（D-08 / D-09）。
 *   2. **明确告知**：开关旁写清「会上传什么、不会上传什么」——
 *      标签名称会上传用于统计分析；作品标题 / 正文 / 素材 / 路径 / 凭据**不会**上传。
 *   3. **用户可控**：可随时开启 / 关闭；关闭后服务端会清除已上传的标签数据。
 *   4. **Renderer 不持有 Token**：所有请求经 window.api.stat* 走 Main。
 *   5. **客户端版本查询**：只查版本信息，**不下载任何文件**。
 */
(function () {
  'use strict';

  // ---- 面板状态（**不含任何凭据**）----
  var st = {
    analyticsEnabled: false,
    tagStatsEnabled: false,
    consentedAt: null,
    synced: false,
    saving: false,
    version: null,
    versionLoading: false,
    versionMessage: ''
  };

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  function setHint(id, text, kind) {
    var e = $(id);
    if (!e) return;
    e.textContent = text == null ? '' : String(text);
    e.className = 'cfg-pat-hint' + (kind ? ' ' + kind : '');
  }

  function setBusy(on) {
    st.saving = !!on;
    var ids = ['statAnalyticsToggle', 'statTagToggle', 'statRefreshBtn', 'statVersionBtn'];
    for (var i = 0; i < ids.length; i++) {
      var e = $(ids[i]);
      if (e) e.disabled = st.saving;
    }
  }

  /** 把授权状态渲染到界面上。 */
  function render() {
    var a = $('statAnalyticsToggle');
    var t = $('statTagToggle');
    if (a) a.checked = !!st.analyticsEnabled;
    if (t) {
      t.checked = !!st.tagStatsEnabled;
      // ★ 标签统计必须蕴含于总开关
      t.disabled = !st.analyticsEnabled;
    }
    var hint = $('statConsentHint');
    if (hint) {
      if (!st.analyticsEnabled && !st.tagStatsEnabled) {
        hint.textContent = '当前：未开启任何统计上传。';
        hint.className = 'cfg-pat-hint';
      } else if (st.tagStatsEnabled) {
        hint.textContent = '当前：已开启使用统计与标签名称统计。';
        hint.className = 'cfg-pat-hint ok';
      } else {
        hint.textContent = '当前：已开启使用统计（不含标签名称）。';
        hint.className = 'cfg-pat-hint ok';
      }
    }
  }

  /** 读取当前授权状态。 */
  function load() {
    if (!window.api || typeof window.api.statConsentGet !== 'function') return;
    window.api.statConsentGet().then(function (r) {
      if (r && r.ok && r.state) {
        st.analyticsEnabled = !!r.state.analyticsEnabled;
        st.tagStatsEnabled = !!r.state.tagStatsEnabled;
        st.consentedAt = r.state.consentedAt || null;
      }
      render();
    }).catch(function (e) {
      setHint('statConsentHint', '读取授权状态失败：' + String((e && e.message) || e), 'fail');
    });
  }

  /**
   * 切换授权。
   *
   * @param {boolean} analytics 使用统计
   * @param {boolean} tags     标签名称统计
   */
  function setConsent(analytics, tags) {
    if (!window.api || typeof window.api.statConsentSet !== 'function') return;
    setBusy(true);
    setHint('statConsentHint', '正在保存…', '');
    window.api.statConsentSet({
      analyticsEnabled: analytics,
      tagStatsEnabled: tags
    }).then(function (r) {
      setBusy(false);
      if (!r || !r.ok) {
        setHint('statConsentHint', (r && r.message) || '保存失败', 'fail');
        return;
      }
      if (r.state) {
        st.analyticsEnabled = !!r.state.analyticsEnabled;
        st.tagStatsEnabled = !!r.state.tagStatsEnabled;
        st.consentedAt = r.state.consentedAt || null;
      }
      st.synced = !!r.synced;
      render();
      if (!r.synced) {
        setHint('statConsentHint', '已在本机保存，但未能同步到服务器（网络或服务不可用）；下次联网时会自动对齐。', 'warn');
      } else {
        setHint('statConsentHint', '', '');
      }
    }).catch(function (e) {
      setBusy(false);
      setHint('statConsentHint', '保存失败：' + String((e && e.message) || e), 'fail');
    });
  }

  /** 查询最新可用版本（只查版本信息）。 */
  function loadVersion() {
    if (!window.api || typeof window.api.clientVersionLatest !== 'function') return;
    st.versionLoading = true;
    setHint('statVersionHint', '正在查询…', '');
    window.api.clientVersionLatest('stable').then(function (r) {
      st.versionLoading = false;
      if (!r || !r.ok) {
        st.version = null;
        setHint('statVersionHint', (r && r.message) || '查询失败', 'fail');
        return;
      }
      st.version = r.latest || null;
      var box = $('statVersionBox');
      if (box) {
        box.textContent = '';
        if (!st.version) {
          box.appendChild(el('div', 'muted', '暂无可用版本记录。'));
        } else {
          var line = el('div');
          line.appendChild(el('strong', '', '最新版本 ' + st.version.version));
          line.appendChild(el('span', 'muted', '（渠道 ' + st.version.channel + '）'));
          if (st.version.mandatory) {
            line.appendChild(el('span', 'stat-mandatory', ' 强制更新'));
          }
          box.appendChild(line);
          if (st.version.notes) {
            box.appendChild(el('div', 'muted', st.version.notes));
          }
          box.appendChild(el('div', 'muted', '本阶段仅提供版本信息查询，不会自动下载或安装。'));
        }
      }
      setHint('statVersionHint', '', '');
    }).catch(function (e) {
      st.versionLoading = false;
      setHint('statVersionHint', '查询失败：' + String((e && e.message) || e), 'fail');
    });
  }

  /** 初始化：绑定事件。 */
  function init() {
    var a = $('statAnalyticsToggle');
    if (a) {
      a.addEventListener('change', function () {
        setConsent(!!a.checked, !!(a.checked && st.tagStatsEnabled));
      });
    }
    var t = $('statTagToggle');
    if (t) {
      t.addEventListener('change', function () {
        setConsent(!!st.analyticsEnabled, !!t.checked);
      });
    }
    var refresh = $('statRefreshBtn');
    if (refresh) refresh.addEventListener('click', load);
    var vb = $('statVersionBtn');
    if (vb) vb.addEventListener('click', loadVersion);

    load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.statConsentPanel = {
    load: load,
    setConsent: setConsent,
    loadVersion: loadVersion,
    getState: function () {
      return {
        analyticsEnabled: st.analyticsEnabled,
        tagStatsEnabled: st.tagStatsEnabled
      };
    }
  };
})();
