'use strict';

// Repair 008 / NEW-001：在线语音启动恢复的用户可见诊断与显式批量重试控制器。
//   · 只读诊断：返回 ready / degraded / failed、脱敏 reasonCode、retryable 与待恢复操作非敏感摘要；
//   · 显式批量重试：只由用户点击触发，不接受/不使用 Renderer 传入的 operationId，
//     每次重试都经既有 Manager 重新读取权威持久化状态并复用既有恢复协调/互斥/门闩；
//   · 所有 IPC 入口校验可信发送方（由主进程注入 isTrustedSender）；
//   · 不读取、不返回、不记录任何密钥明文；不调用任何在线收费 API。

const SAFE_CODE_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const DEFAULT_RETRY_CHANNEL = 'voice-online:credential-recover-pending';

function sanitizeReasonCode(value, fallback) {
  const raw = (value === undefined || value === null) ? '' : String(value).trim();
  if (raw && SAFE_CODE_RE.test(raw)) return raw;
  return fallback || 'startup_recovery_failed';
}

function sanitizeOperationId(value) {
  const raw = (value === undefined || value === null) ? '' : String(value).trim();
  return (raw && SAFE_CODE_RE.test(raw)) ? raw : '';
}

function sanitizePendingItems(rawList) {
  const src = Array.isArray(rawList) ? rawList : [];
  const out = [];
  for (let i = 0; i < src.length && out.length < 50; i++) {
    const item = src[i];
    if (!item || typeof item !== 'object') continue;
    const operationId = sanitizeOperationId(item.operationId || item.opId || '');
    if (!operationId) continue;
    const summary = {
      operationId: operationId,
      stage: sanitizeReasonCode(item.stage || 'unknown', 'unknown'),
      orphan: item.orphan === true
    };
    const oldOperationId = sanitizeOperationId(item.oldOperationId || '');
    if (oldOperationId) summary.oldOperationId = oldOperationId;
    if (item.completedInvalid === true) summary.completedInvalid = true;
    out.push(summary);
  }
  return out;
}

// Repair 008 / Final Gap B：note / recoveryPath 等内容级脱敏。
//   · control 字符剔除；
//   · API Key（sk-...）、Bearer/Basic 凭据、敏感 key=value、URL userinfo/query、
//     绝对路径（Windows 盘符 / UNC / POSIX / ~ 家目录）、凭据/操作 ID 一律替换；
//   · 长度截断且绝不原样返回疑似敏感内容。
function sanitizeSafeText(value, maxLen) {
  if (typeof value !== 'string') return null;
  let s = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  s = s.replace(/\bsk-[A-Za-z0-9_-]{4,}/g, '[redacted]');
  s = s.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted]');
  s = s.replace(/\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|authorization|credentialId|credential_id|secretRef|secretValue)\s*[:=]\s*[^\s,;，；]+/gi, '$1=[redacted]');
  s = s.replace(/\b((?:https?|wss?):\/\/)[^\/@\s"'<>]+@/gi, '$1[redacted]@');
  s = s.replace(/\b((?:https?|wss?):\/\/[^\s"'<>?#]+)\?[^\s"'<>#]*/gi, '$1?[redacted]');
  s = s.replace(/\b[A-Za-z]:\\[^\s，。；;"'<>]+/g, '[path]');
  s = s.replace(/\\\\[^\s，。；;"'<>]+/g, '[path]');
  s = s.replace(/(^|[\s(（:：=])((?:~[\\/]|\.\.?[\\/]|\/)[^\s，。；;"'<>]*)/g, '$1[path]');
  s = s.replace(/\b(?:cid|cred|credential|vop|op)[_-][A-Za-z0-9_-]{4,}\b/gi, '[id]');
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s || null;
}

function sanitizeDiagnostic(diagnostic, fallbackReason) {
  if (!diagnostic || typeof diagnostic !== 'object') return null;
  const out = {
    reasonCode: sanitizeReasonCode(diagnostic.reasonCode || diagnostic.errorCode, fallbackReason || 'startup_recovery_failed'),
    retryable: diagnostic.retryable === true,
    degraded: diagnostic.degraded === true
  };
  const note = sanitizeSafeText(diagnostic.note, 300);
  if (note) out.note = note;
  const recoveryPath = sanitizeSafeText(diagnostic.recoveryPath, 400);
  if (recoveryPath) out.recoveryPath = recoveryPath;
  return out;
}

// Repair 008 / Final Gap B：显式重试异常分类。
//   · 仅当异常没有明确硬失败证据时按可重试失败（degraded）处理；
//   · retryable===false / hardFailure===true / 已知硬失败代码或损坏/一致性错误信息 → 硬失败（failed）。
const RETRY_HARD_EXCEPTION_CODES = [
  'consistency_failed', 'registry_unavailable', 'operation_state_corrupt',
  'operation_state_invalid', 'invalid_operation_state', 'operation_state_schema_invalid',
  'operation_not_recoverable', 'hard_failure'
];
function classifyRetryException(e) {
  const o = (e && typeof e === 'object') ? e : {};
  const msg = (e === undefined || e === null) ? '' : String(o.message || e);
  const code = String(o.code || o.reasonCode || o.errorCode || '');
  let hard = o.retryable === false || o.hardFailure === true;
  if (!hard && RETRY_HARD_EXCEPTION_CODES.indexOf(code) >= 0) hard = true;
  if (!hard) {
    for (let i = 0; i < RETRY_HARD_EXCEPTION_CODES.length; i++) {
      if (msg.indexOf(RETRY_HARD_EXCEPTION_CODES[i]) >= 0) { hard = true; break; }
    }
  }
  if (!hard && /\bcorrupt(?:ed|ion)?\b|一致性校验失败/i.test(msg)) hard = true;
  if (hard) {
    return { retryable: false, reasonCode: sanitizeReasonCode(code, 'replace_recovery_hard_failure') };
  }
  return { retryable: true, reasonCode: 'replace_recovery_exception' };
}

function createOnlineVoiceStartupRecoveryController(deps) {
  const d = deps || {};
  const isTrustedSender = typeof d.isTrustedSender === 'function' ? d.isTrustedSender : function () { return false; };
  const isWindowOpen = typeof d.isWindowOpen === 'function' ? d.isWindowOpen : function () { return true; };
  const getState = typeof d.getState === 'function' ? d.getState : function () { return { gate: 'pending', degraded: false, diagnostic: null }; };
  const setState = typeof d.setState === 'function' ? d.setState : function () {};
  const getPendingSummary = typeof d.getPendingSummary === 'function' ? d.getPendingSummary : function () { return { ok: false, reasonCode: 'recover_scan_unavailable', pending: [] }; };
  const recoverPending = typeof d.recoverPending === 'function' ? d.recoverPending : function () { return Promise.resolve({ ok: false, reasonCode: 'recover_scan_unavailable', retryable: true }); };
  // Repair 008 / Final Gap B：主进程 IPC 注册状态可观察；未成功后端不得伪装可用。
  const isIpcAvailable = typeof d.isIpcAvailable === 'function' ? d.isIpcAvailable : function () { return true; };
  const logger = d.logger || null;

  let inFlight = null;
  let lastOutcome = null;

  function readState() {
    try {
      const st = getState();
      return (st && typeof st === 'object') ? st : {};
    } catch (_e) { return {}; }
  }

  function applyState(patch) {
    try { setState(patch || {}); } catch (_e) {}
  }

  function log(level, message, meta) {
    try {
      if (logger && typeof logger[level] === 'function') logger[level](message, meta);
    } catch (_e) {}
  }

  function trusted(event) {
    try { return isTrustedSender(event) === true; } catch (_e) { return false; }
  }

  function windowOpen() {
    try { return isWindowOpen() === true; } catch (_e) { return false; }
  }

  function ipcAvailable() {
    try { return isIpcAvailable() === true; } catch (_e) { return false; }
  }

  // Repair 008 Final Acceptance Gap 002 / A：gate 是权威状态；非法/缺失 gate 必须 fail-closed，
  //   不得按 pending 处理，也不得由 diagnostic.retryable 覆盖 failed 门闩。
  function normalizeGate(value) {
    return (value === 'failed' || value === 'degraded' || value === 'ready' || value === 'pending') ? value : 'invalid';
  }

  function ipcUnavailableRejected() {
    return {
      ok: false, status: 'failed', reasonCode: 'startup_recovery_ipc_unavailable',
      errorCode: 'startup_recovery_ipc_unavailable', retryable: false,
      ipcUnavailable: true, rejected: true,
      pending: [], pendingCount: 0, pendingReadOk: false, pendingReadFailed: true
    };
  }

  function getDiagnostic(event) {
    if (!trusted(event)) {
      return { ok: false, reasonCode: 'untrusted_sender', errorCode: 'untrusted_sender', retryable: false };
    }
    if (!ipcAvailable()) return ipcUnavailableRejected();
    const st = readState();
    const gate = normalizeGate(st.gate);
    const diagRaw = (st.diagnostic && typeof st.diagnostic === 'object') ? st.diagnostic : null;
    const diag = sanitizeDiagnostic(diagRaw, 'startup_recovery_failed');

    let pendingRes = null;
    try { pendingRes = getPendingSummary(); } catch (_e) { pendingRes = null; }
    if (!pendingRes || typeof pendingRes !== 'object') pendingRes = { ok: false, reasonCode: 'operation_state_read_failed', pending: [] };
    const pendingReadOk = pendingRes.ok === true;
    const rawPending = pendingReadOk && Array.isArray(pendingRes.pending) ? pendingRes.pending : [];
    const pendingSummary = pendingReadOk ? sanitizePendingItems(rawPending) : [];
    const pendingCount = pendingReadOk ? rawPending.length : 0;

    let status;
    if (gate === 'failed' || gate === 'invalid') status = 'failed';
    else if (gate === 'degraded' || gate === 'pending' || !pendingReadOk || pendingCount > 0) status = 'degraded';
    else status = 'ready';

    let reasonCode = 'ok';
    if (status === 'failed') {
      reasonCode = gate === 'invalid'
        ? 'startup_recovery_invalid_gate'
        : ((diag && diag.reasonCode) ? diag.reasonCode : 'startup_recovery_failed');
    } else if (status === 'degraded') {
      if (diag && diag.reasonCode) reasonCode = diag.reasonCode;
      else if (!pendingReadOk) reasonCode = sanitizeReasonCode(pendingRes.reasonCode, 'operation_state_read_failed');
      else if (pendingCount > 0) reasonCode = 'replace_recovery_pending';
      else if (gate === 'pending') reasonCode = 'startup_recovery_pending';
      else reasonCode = 'startup_recovery_degraded';
    }

    return {
      ok: true,
      status: status,
      reasonCode: reasonCode,
      retryable: status === 'degraded',
      degraded: status === 'degraded',
      pending: pendingSummary,
      pendingCount: pendingCount,
      pendingReadOk: pendingReadOk,
      pendingReadFailed: !pendingReadOk,
      pendingSummary: pendingSummary,
      retrying: !!inFlight,
      lastRetryStatus: lastOutcome ? lastOutcome.status : null,
      retryAction: DEFAULT_RETRY_CHANNEL,
      diagnostic: diag,
      note: status === 'degraded'
        ? 'degraded start diagnostic (read-only); recovery runs only after explicit user retry'
        : null
    };
  }

  function mapOutcome(res) {
    if (res && res.ok === true) {
      return { status: 'completed', reasonCode: 'ok', retryable: false };
    }
    const failedCount = Number(res && res.failed) || 0;
    const pendingCount = Number(res && res.pending) || 0;
    const reasonCode = sanitizeReasonCode(res && (res.reasonCode || res.errorCode), 'replace_recovery_failed');
    if (failedCount > 0 && !(res && res.retryable === true)) {
      return { status: 'failed', reasonCode: reasonCode, retryable: false };
    }
    if (res && res.retryable === true) {
      if (pendingCount > 0 && failedCount === 0) return { status: 'waiting', reasonCode: reasonCode, retryable: true };
      return { status: 'retryable_failure', reasonCode: reasonCode, retryable: true };
    }
    if (pendingCount > 0) {
      return { status: 'waiting', reasonCode: reasonCode, retryable: true };
    }
    if (res && res.readFailed === true) {
      return { status: 'retryable_failure', reasonCode: reasonCode, retryable: true };
    }
    return { status: 'failed', reasonCode: reasonCode, retryable: false };
  }

  function retryPending(event) {
    if (!trusted(event)) {
      return Promise.resolve({
        ok: false, status: 'failed', reasonCode: 'untrusted_sender', errorCode: 'untrusted_sender',
        retryable: false, rejected: true
      });
    }
    if (!ipcAvailable()) {
      return Promise.resolve(ipcUnavailableRejected());
    }
    if (!windowOpen()) {
      return Promise.resolve({
        ok: false, status: 'failed', reasonCode: 'main_window_closed', errorCode: 'main_window_closed',
        retryable: false, windowClosed: true
      });
    }
    const st = readState();
    const gate = normalizeGate(st.gate);
    const diag = (st.diagnostic && typeof st.diagnostic === 'object') ? st.diagnostic : null;
    // Repair 008 Final Acceptance Gap 002 / A：failed 一律拒绝，不得由 diagnostic.retryable=true 绕过；
    //   非法 gate 同样 fail-closed。合法恢复必须先由主进程显式进入 degraded 再显式重试。
    if (gate === 'failed' || gate === 'invalid') {
      return Promise.resolve({
        ok: false, status: 'failed',
        reasonCode: gate === 'invalid'
          ? 'startup_recovery_invalid_gate'
          : sanitizeReasonCode(diag && diag.reasonCode, 'startup_recovery_failed'),
        retryable: false
      });
    }
    if (gate === 'pending') {
      return Promise.resolve({
        ok: false, status: 'waiting', reasonCode: 'startup_recovery_pending', retryable: true
      });
    }
    if (inFlight) return inFlight;

    const startedGate = gate;
    const startedReason = sanitizeReasonCode(diag && diag.reasonCode, 'unknown');
    inFlight = Promise.resolve().then(function () {
      log('info', '[startup-recovery] explicit batch retry started', {
        gate: startedGate,
        reasonCode: startedReason
      });
      // 关键：不传入 event/payload/operationId；recoverPending 每次从权威持久化重新读取。
      return recoverPending();
    }).then(function (res) {
      const outcome = mapOutcome(res);
      const scanned = Math.max(0, Number(res && res.scanned) || 0);
      const recovered = Math.max(0, Number(res && res.recovered) || 0);
      const pendingCount = Math.max(0, Number(res && res.pending) || 0);
      const failedCount = Math.max(0, Number(res && res.failed) || 0);
      const rawPending = (res && (Array.isArray(res.pending) ? res.pending : Array.isArray(res.pendingItems) ? res.pendingItems : []));
      const pendingSummary = sanitizePendingItems(rawPending);
      const base = {
        scanned: scanned,
        recovered: recovered,
        pending: pendingCount,
        failed: failedCount,
        pendingSummary: pendingSummary
      };

      if (outcome.status === 'completed') {
        applyState({ gate: 'ready', degraded: false, diagnostic: null });
        const result = Object.assign({ ok: true, status: 'completed', reasonCode: 'ok', retryable: false }, base);
        lastOutcome = result;
        log('info', '[startup-recovery] explicit batch retry completed', {
          scanned: scanned, recovered: recovered
        });
        return result;
      }

      if (outcome.status === 'waiting') {
        const diagNew = {
          reasonCode: outcome.reasonCode,
          retryable: true,
          degraded: true,
          pending: pendingCount,
          failed: failedCount,
          retryAction: DEFAULT_RETRY_CHANNEL,
          note: 'explicit retry still pending; no automatic retry loop'
        };
        applyState({ gate: 'degraded', degraded: true, diagnostic: diagNew });
        const result = Object.assign({ ok: false, status: 'waiting', reasonCode: outcome.reasonCode, retryable: true }, base);
        lastOutcome = result;
        log('warn', '[startup-recovery] explicit batch retry still waiting', {
          reasonCode: outcome.reasonCode, pending: pendingCount, failed: failedCount
        });
        return result;
      }

      if (outcome.status === 'retryable_failure') {
        const diagNew = {
          reasonCode: outcome.reasonCode,
          retryable: true,
          degraded: true,
          pending: pendingCount,
          failed: failedCount,
          retryAction: DEFAULT_RETRY_CHANNEL,
          note: 'explicit retry failed with retryable error; storage remains degraded'
        };
        applyState({ gate: 'degraded', degraded: true, diagnostic: diagNew });
        const result = Object.assign({ ok: false, status: 'retryable_failure', reasonCode: outcome.reasonCode, retryable: true }, base);
        lastOutcome = result;
        log('warn', '[startup-recovery] explicit batch retry retryable failure', {
          reasonCode: outcome.reasonCode, pending: pendingCount, failed: failedCount
        });
        return result;
      }

      const diagNew = {
        reasonCode: outcome.reasonCode,
        retryable: false,
        degraded: false,
        pending: pendingCount,
        failed: failedCount,
        recoveryPath: '检查 AI 凭据存储与一致性校验结果后重启；不要重复自动恢复'
      };
      applyState({ gate: 'failed', degraded: false, diagnostic: diagNew });
      const result = Object.assign({ ok: false, status: 'failed', reasonCode: outcome.reasonCode, retryable: false }, base);
      lastOutcome = result;
      log('error', '[startup-recovery] explicit batch retry hard failed', {
        reasonCode: outcome.reasonCode, failed: failedCount
      });
      return result;
    }).catch(function (e) {
      // Repair 008 / Final Gap B：区分可重试异常与硬失败异常，不得无条件当作可重试故障；
      //   不向 Renderer 返回/记录原始 e.message（仅返回安全 reasonCode）。
      const cls = classifyRetryException(e);
      const reasonCode = cls.reasonCode;
      if (cls.retryable === false) {
        const diagNew = {
          reasonCode: reasonCode,
          retryable: false,
          degraded: false,
          retryAction: DEFAULT_RETRY_CHANNEL,
          recoveryPath: '检查 AI 凭据存储与一致性校验结果后重启；不要重复自动恢复'
        };
        applyState({ gate: 'failed', degraded: false, diagnostic: diagNew });
        const hardResult = {
          ok: false, status: 'failed', reasonCode: reasonCode, retryable: false,
          scanned: 0, recovered: 0, pending: 0, failed: 0, pendingSummary: []
        };
        lastOutcome = hardResult;
        log('error', '[startup-recovery] explicit batch retry hard exception', { reasonCode: reasonCode });
        return hardResult;
      }
      const diagNew = {
        reasonCode: reasonCode,
        retryable: true,
        degraded: true,
        retryAction: DEFAULT_RETRY_CHANNEL,
        note: 'explicit retry threw an exception; state remains degraded'
      };
      applyState({ gate: 'degraded', degraded: true, diagnostic: diagNew });
      const result = {
        ok: false, status: 'retryable_failure', reasonCode: reasonCode, retryable: true,
        scanned: 0, recovered: 0, pending: 0, failed: 0, pendingSummary: []
      };
      lastOutcome = result;
      log('warn', '[startup-recovery] explicit batch retry threw', { reasonCode: reasonCode });
      return result;
    }).then(function (result) {
      inFlight = null;
      lastOutcome = result;
      if (!windowOpen()) {
        result.windowClosed = true;
      }
      return result;
    }, function (err) {
      inFlight = null;
      throw err;
    });
    return inFlight;
  }

  return {
    getDiagnostic: getDiagnostic,
    retryPending: retryPending,
    isInFlight: function () { return !!inFlight; }
  };
}

module.exports = {
  DEFAULT_RETRY_CHANNEL,
  sanitizeReasonCode,
  sanitizeOperationId,
  sanitizePendingItems,
  createOnlineVoiceStartupRecoveryController
};
