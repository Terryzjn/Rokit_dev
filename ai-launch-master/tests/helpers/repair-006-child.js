'use strict';

// Repair 006 故障注入 / 跨进程重启验证 worker。
// 读取 spec JSON（argv[2]）：
//   mode = replace-fault | recover | verify
// 所有状态落在共享 SQLite 文件，父子进程通过真实 Store / Registry 复核。

const fs = require('fs');
const h = require('./repair-005-env');

function emit(obj) {
  process.stdout.write('__RESULT__' + JSON.stringify(obj) + '\n');
}

async function main() {
  const specPath = process.argv[2];
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const env = h.createPersistentEnv({ dir: spec.dir });
  const capId = spec.capabilityId || (env.tts.getProviderCapabilityInfo(spec.providerId) || {}).capabilityId;
  const primaryConsumerId = spec.primaryConsumerId || (env.tts.getProviderCapabilityInfo(spec.providerId) || {}).consumerId;
  const mgr = env.buildManager();
  const snapshot = function () {
    return h.collectState(env, spec.oldOpId, spec.oldCid, spec.consumerIds || [], capId, primaryConsumerId);
  };

  if (spec.mode === 'replace-fault') {
    const fault = spec.fault || '';
    let fired = false;
    const origCas = env.storage.compareAndSwapOperation.bind(env.storage);
    env.storage.compareAndSwapOperation = function (opId, expectedRev, record) {
      const rr = record && record.replaceRecovery;
      if (!fired && rr) {
        if (fault === 'terminating_old_write_fail' && rr.stage === 'terminating_old' &&
            rr.completed !== true && !rr.lastErrorCode) {
          fired = true;
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
        if (fault === 'committed_write_fail' && rr.stage === 'committed' && rr.completed === true) {
          fired = true;
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
      }
      return origCas(opId, expectedRev, record);
    };
    if (fault === 'create_fail_binding_committed' || fault === 'mirror_fail_binding_committed') {
      const origSecret = env.service.secretInput.bind(env.service);
      env.service.secretInput = async function (input) {
        const res = await origSecret(input);
        if (res && res.ok === true && res.credentialId) {
          fired = true;
          if (fault === 'mirror_fail_binding_committed') {
            return Object.assign({}, res, {
              ok: false,
              reasonCode: 'credential_ref_mirror_failed',
              errorCode: 'credential_ref_mirror_failed',
              bindingCommitted: true,
              mirrorFailed: true,
              mirrorReason: 'injected_mirror_failure'
            });
          }
          return Object.assign({}, res, {
            ok: false,
            reasonCode: 'credential_create_failed',
            errorCode: 'credential_create_failed',
            bindingCommitted: true
          });
        }
        return res;
      };
    }
    let result;
    try {
      result = await mgr.replace({
        providerId: spec.providerId,
        operationId: spec.oldOpId,
        scope: spec.scope,
        newSecret: spec.newSecret
      });
    } catch (e) {
      result = { ok: false, thrown: String((e && e.message) || e) };
    }
    emit({
      mode: spec.mode,
      fault: fault,
      fired: fired,
      result: {
        ok: !!(result && result.ok),
        action: result && result.action,
        reasonCode: result && result.reasonCode,
        pending: !!(result && result.pending),
        retryable: !!(result && result.retryable),
        recoveryPersisted: result && result.recoveryPersisted,
        replacedOperationId: result && result.replacedOperationId,
        credentialId: result && result.credentialId,
        operationId: result && result.operation && (result.operation.operationId || result.operation.operationId),
        recoveryStage: result && result.operation && result.operation.replaceRecovery ? result.operation.replaceRecovery.stage : null,
        recoveryCompleted: !!(result && result.operation && result.operation.replaceRecovery && result.operation.replaceRecovery.completed === true)
      },
      state: snapshot()
    });
    env.close();
    return;
  }

  if (spec.mode === 'recover' || spec.mode === 'verify') {
    if (spec.disableBindAll === true) {
      env.service.bind = async function () { throw new Error('bind_disabled_for_test'); };
      if (env.registry && typeof env.registry.bindConsumer === 'function') {
        env.registry.bindConsumer = function () { throw new Error('registry_bind_disabled_for_test'); };
      }
    }
    if (spec.fault && !spec.__applied) {
      const fault = spec.fault;
      let fired = false;
      const origCas = env.storage.compareAndSwapOperation.bind(env.storage);
      env.storage.compareAndSwapOperation = function (opId, expectedRev, record) {
        const rr = record && record.replaceRecovery;
        if (!fired && rr && fault === 'conflict_once' && rr.stage === 'restored') {
          fired = true;
          return { ok: false, saved: false, conflict: true, reasonCode: 'operation_state_changed', current: null };
        }
        if (!fired && rr && fault === 'committed_write_fail_recover' && rr.stage === 'committed' && rr.completed === true) {
          fired = true;
          return { ok: false, saved: false, conflict: false, reasonCode: 'operation_state_persist_failed' };
        }
        return origCas(opId, expectedRev, record);
      };
      spec.__fired = fired;
    }
    const before = snapshot();
    const listedBefore = mgr.listPendingReplacements();
    const first = await mgr.recoverPendingReplacements();
    const afterFirst = snapshot();
    const second = await mgr.recoverPendingReplacements();
    const afterSecond = snapshot();
    emit({
      mode: spec.mode,
      listedBefore: listedBefore,
      first: first,
      second: second,
      faultFired: !!spec.__fired,
      before: before,
      afterFirst: afterFirst,
      afterSecond: afterSecond
    });
    env.close();
    return;
  }

  throw new Error('unknown worker mode: ' + spec.mode);
}

main().catch(function (e) {
  process.stderr.write('[worker] fatal ' + ((e && e.stack) || e) + '\n');
  try { process.stdout.write('__RESULT__' + JSON.stringify({ fatal: String((e && e.message) || e) }) + '\n'); } catch (_e) {}
  process.exit(90);
});
