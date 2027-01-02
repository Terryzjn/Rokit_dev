'use strict';

// Repair 005 / P0-3：在线语音凭据 operation 状态的持久化适配器（voiceOnlineOperations）。
//   · 文档存于 settings_kv 的 voiceOnlineOperations 键（JSON：{ version, operations }）；
//   · compareAndSwapOperation(operationId, expectedRevision, record) 提供按 operation 的原子
//     条件更新：在 SQLite 事务内校验目标 operation 的 revision 是否仍等于 expectedRevision，
//     再写入整份最新文档（保存其他 operation 的并发更新，不产生陈旧覆盖）；
//   · expectedRevision = null 表示要求目标 operation 当前不存在（首次写入）；
//   · 存储不支持 compareAndSwapSettingKv 时返回 null，由 manager 使用兼容回退路径。

const KEY = 'voiceOnlineOperations';

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function normalizeRevision(rec) {
  if (!rec || typeof rec !== 'object') return null;
  if (rec.revision === undefined || rec.revision === null) return null;
  const n = Number(rec.revision);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function parseDoc(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch (_e) { return undefined; }
  }
  return raw;
}

function createOnlineVoiceOperationStorage(deps) {
  const d = (deps && typeof deps === 'object') ? deps : {};
  const getStore = typeof d.getStore === 'function' ? d.getStore : function () { return d.store || null; };
  function requireStore() {
    const s = getStore();
    if (!s) throw new Error('store_unavailable');
    return s;
  }
  return {
    load: function () {
      const s = requireStore();
      if (typeof s.getSettingKv !== 'function') return null;
      const raw = s.getSettingKv(KEY);
      const doc = parseDoc(raw);
      if (doc === undefined) throw new Error('operation_state_corrupt');
      if (doc === null) return null;
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('operation_state_corrupt');
      return doc;
    },
    save: function (obj) {
      const s = requireStore();
      if (typeof s.upsertSettingKv !== 'function') throw new Error('settings_kv_unavailable');
      s.upsertSettingKv(KEY, JSON.stringify(obj));
    },
    compareAndSwapOperation: function (operationId, expectedRevision, record) {
      const s = requireStore();
      if (typeof s.compareAndSwapSettingKv !== 'function') return null;
      const opId = String(operationId || '');
      if (!opId || !record || typeof record !== 'object') {
        return { ok: false, saved: false, conflict: false, reasonCode: 'invalid_request' };
      }
      const hasExpected = expectedRevision !== undefined && expectedRevision !== null && expectedRevision !== '__absent__';
      const expRev = hasExpected ? Number(expectedRevision) : null;
      if (hasExpected && (!Number.isFinite(expRev) || expRev < 0)) {
        return { ok: false, saved: false, conflict: false, reasonCode: 'invalid_expected_revision' };
      }
      for (let attempt = 0; attempt < 32; attempt++) {
        let raw;
        try {
          raw = s.getSettingKv(KEY);
        } catch (_eRead) {
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
        const parsed = parseDoc(raw);
        if (parsed === undefined) {
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
        if (parsed !== null && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
            !parsed.operations || typeof parsed.operations !== 'object' || Array.isArray(parsed.operations))) {
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
        const ops = parsed ? parsed.operations : {};
        const hasCur = Object.prototype.hasOwnProperty.call(ops, opId);
        const cur = hasCur && ops[opId] && typeof ops[opId] === 'object' ? ops[opId] : null;
        const curRev = normalizeRevision(cur);
        if (hasExpected) {
          if (!cur || curRev === null || curRev !== Math.floor(expRev)) {
            return {
              ok: false, saved: false, conflict: true, reasonCode: 'operation_state_changed',
              current: cur ? clone(cur) : null
            };
          }
        } else if (hasCur) {
          return {
            ok: false, saved: false, conflict: true, reasonCode: 'operation_state_changed',
            current: cur ? clone(cur) : null
          };
        }
        let nextRaw;
        try {
          const nextOps = {};
          for (const k of Object.keys(ops)) nextOps[k] = ops[k];
          nextOps[opId] = clone(record);
          nextRaw = JSON.stringify({ version: 1, operations: nextOps });
        } catch (_eClone) {
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
        let res;
        try {
          res = s.compareAndSwapSettingKv(KEY, raw === undefined ? null : raw, nextRaw);
        } catch (_e) {
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
        if (res && res.ok === true) {
          return { ok: true, saved: true, conflict: false, rec: clone(record) };
        }
        if (res && res.conflict === true) continue; // 其他 operation/连接更新了文档：重读最新文档后重试
        return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
      }
      let current = null;
      try {
        const rawLast = s.getSettingKv(KEY);
        const parsedLast = parseDoc(rawLast);
        const opsLast = parsedLast && typeof parsedLast === 'object' && !Array.isArray(parsedLast) &&
          parsedLast.operations && typeof parsedLast.operations === 'object' && !Array.isArray(parsedLast.operations)
          ? parsedLast.operations : {};
        if (Object.prototype.hasOwnProperty.call(opsLast, opId) && opsLast[opId] && typeof opsLast[opId] === 'object') {
          current = clone(opsLast[opId]);
        }
      } catch (_eLast) { current = null; }
      return { ok: false, saved: false, conflict: true, reasonCode: 'operation_state_changed', current: current };
    }
  };
}

module.exports = { createOnlineVoiceOperationStorage, KEY };
