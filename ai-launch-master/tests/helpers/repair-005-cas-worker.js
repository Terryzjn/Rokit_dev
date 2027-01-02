'use strict';

// Repair 005 双 Manager 原子 CAS 并发 worker（独立 Node 进程，各自独立 Store 连接与 Manager）。
// barrierDir 文件屏障同步两个进程同时提交同一 operation 的不同状态。

const fs = require('fs');
const path = require('path');
const h = require('./repair-005-env');

function sleepMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_e) {}
}

async function main() {
  const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const env = h.createPersistentEnv({ dir: spec.dir });
  const mgr = env.buildManager();
  // 预热缓存（两个 Manager 都在提交前读取同一 revision）；用 list 只读加载缓存。
  mgr.list({});
  fs.mkdirSync(spec.barrierDir, { recursive: true });
  const tag = spec.tag || spec.action;
  const otherTag = spec.otherTag || spec.otherAction;
  const mine = path.join(spec.barrierDir, spec.barrierKey + '-' + tag + '.ready');
  const other = path.join(spec.barrierDir, spec.barrierKey + '-' + otherTag + '.ready');
  fs.writeFileSync(mine, String(process.pid), 'utf8');
  const deadline = Date.now() + 15000;
  while (!fs.existsSync(other)) {
    if (Date.now() > deadline) throw new Error('barrier timeout waiting ' + other);
    sleepMs(2);
  }
  let res;
  if (spec.action === 'markConfigSaved') {
    res = mgr.markConfigSaved({
      operationId: spec.opId,
      credentialRef: spec.credentialRef || { credentialId: 'cred_cas_' + spec.barrierKey, issuer: 'openai' }
    });
  } else if (spec.action === 'markSaveFailed') {
    res = mgr.markSaveFailed({ operationId: spec.opId, errorCode: 'cas_save_failed_' + spec.barrierKey });
  } else if (spec.action === 'reconcile') {
    res = mgr.reconcile({ operationId: spec.opId });
  } else {
    throw new Error('unknown action ' + spec.action);
  }
  // 直接读取持久化文档（不触发 get() 对账写回），确认实际落盘版本。
  const rawDoc = h.readRawDoc(env.store);
  const recNow = rawDoc && rawDoc.operations ? rawDoc.operations[spec.opId] : null;
  fs.writeFileSync(spec.resultPath, JSON.stringify({
    action: spec.action,
    ok: !!(res && res.ok),
    reasonCode: (res && res.reasonCode) || null,
    conflict: !!(res && res.conflict),
    operation: res && res.operation ? { state: res.operation.state, revision: res.operation.revision } : null,
    persisted: recNow ? {
      state: recNow.state, revision: recNow.revision,
      credentialRefId: recNow.credentialRef ? recNow.credentialRef.credentialId : null
    } : null
  }), 'utf8');
  env.close();
}

main().catch(function (e) {
  try {
    const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    if (spec && spec.resultPath) fs.writeFileSync(spec.resultPath, JSON.stringify({ fatal: String((e && e.stack) || e) }), 'utf8');
  } catch (_e) {}
  process.stderr.write('[cas-worker] fatal ' + ((e && e.stack) || e) + '\n');
  process.exit(1);
});