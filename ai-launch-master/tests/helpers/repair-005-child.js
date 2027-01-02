'use strict';

// Repair 005 故障注入 / 崩溃恢复子进程 worker。
// 由测试通过 node 启动；读取 spec JSON（argv[2]）：
//   mode = replace-crash | replace-ok | recover | verify
// 退出码：41..46 = 指定故障注入点；0 = 正常完成。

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

  if (spec.mode === 'replace-crash' || spec.mode === 'replace-ok') {
    const sc = spec.scenario || '';
    let fired = false;
    if (sc === 'snapshot_before') {
      const origCas = env.storage.compareAndSwapOperation.bind(env.storage);
      env.storage.compareAndSwapOperation = function (operationId, expectedRev, record) {
        if (!fired && record && record.replaceRecovery && record.operationId !== spec.oldOpId) {
          fired = true;
          process.stderr.write('[worker] fault snapshot_before exit 41\n');
          process.exit(41);
        }
        return origCas(operationId, expectedRev, record);
      };
    } else if (sc === 'snapshot_after') {
      const origSecret = env.service.secretInput.bind(env.service);
      env.service.secretInput = async function (input) {
        if (!fired) {
          fired = true;
          process.stderr.write('[worker] fault snapshot_after exit 42\n');
          process.exit(42);
        }
        return await origSecret(input);
      };
    } else if (sc === 'old_op_midway') {
      const origDelete = env.service.delete.bind(env.service);
      env.service.delete = async function (input) {
        if (!fired && input && input.credentialId === spec.oldCid) {
          fired = true;
          process.stderr.write('[worker] fault old_op_midway exit 43\n');
          process.exit(43);
        }
        return await origDelete(input);
      };
    } else if (sc === 'new_created') {
      const origRevoke = env.service.revoke.bind(env.service);
      env.service.revoke = async function (input) {
        if (!fired && input && input.credentialId === spec.oldCid) {
          fired = true;
          process.stderr.write('[worker] fault new_created exit 44\n');
          process.exit(44);
        }
        return await origRevoke(input);
      };
    } else if (sc === 'rollback_midway') {
      const origRevoke = env.service.revoke.bind(env.service);
      env.service.revoke = async function (input) {
        if (input && input.credentialId === spec.oldCid && !fired) {
          return { ok: false, reasonCode: 'old_revoke_denied' };
        }
        return await origRevoke(input);
      };
      const origDelete = env.service.delete.bind(env.service);
      env.service.delete = async function (input) {
        if (!fired && input && input.credentialId !== spec.oldCid) {
          fired = true;
          process.stderr.write('[worker] fault rollback_midway exit 45\n');
          process.exit(45);
        }
        return await origDelete(input);
      };
    } else if (sc === 'old_binding_midway') {
      const origRevoke = env.service.revoke.bind(env.service);
      env.service.revoke = async function (input) {
        if (input && input.credentialId === spec.oldCid) {
          return { ok: false, reasonCode: 'old_revoke_denied' };
        }
        return await origRevoke(input);
      };
      const origSecret = env.service.secretInput.bind(env.service);
      env.service.secretInput = async function (input) {
        const res = await origSecret(input);
        if (res && res.ok === true) {
          // 模拟替换过程中旧凭据在多个 consumer 上被解绑到一半。
          for (const c of (spec.consumerIds || [])) {
            if (c && c !== primaryConsumerId) {
              try { env.registry.removeBinding(c, capId); } catch (_e) {}
            }
          }
        }
        return res;
      };
      let bindCalls = 0;
      const origBind = env.service.bind.bind(env.service);
      env.service.bind = async function (input) {
        bindCalls += 1;
        if (bindCalls >= 2) {
          process.stderr.write('[worker] fault old_binding_midway exit 46\n');
          process.exit(46);
        }
        return await origBind(input);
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
    emit({ mode: spec.mode, scenario: sc, fired: fired, result: {
      ok: !!(result && result.ok), action: result && result.action, reasonCode: result && result.reasonCode,
      replacedOperationId: result && result.replacedOperationId, credentialId: result && result.credentialId,
      rollback: result && result.rollback, oldRestore: result && result.oldRestore,
      operationId: result && result.operation && result.operation.operationId
    }, state: snapshot() });
    env.close();
    return;
  }

  if (spec.mode === 'recover' || spec.mode === 'verify') {
    let serviceBindCalls = 0;
    let registryBindCalls = 0;
    if (spec.disableServiceBind === true) {
      env.service.bind = function () { throw new Error('bind_disabled_for_test'); };
    } else {
      const origBindReal = env.service.bind.bind(env.service);
      env.service.bind = async function (input) {
        serviceBindCalls += 1;
        return await origBindReal(input);
      };
    }
    if (env.registry && typeof env.registry.bindConsumer === 'function') {
      const origRegBind = env.registry.bindConsumer.bind(env.registry);
      env.registry.bindConsumer = function (input) {
        registryBindCalls += 1;
        return origRegBind(input);
      };
    }
    if (spec.disableDelete === true) {
      const origDel = env.service.delete.bind(env.service);
      env.service.delete = async function (input) {
        if (input && input.credentialId !== spec.oldCid) {
          return { ok: false, reasonCode: 'delete_denied_for_test' };
        }
        return await origDel(input);
      };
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
      before: before,
      afterFirst: afterFirst,
      afterSecond: afterSecond,
      serviceBindCalls: serviceBindCalls,
      registryBindCalls: registryBindCalls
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