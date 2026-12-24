'use strict';

// Rokit · 定时发布权限再验证测试
//
// 目标（任务 ROKIT-STAGE4-PUBLISH-PERMISSION-001 §八 / §十 第 9/10 项）：
//   · 定时发布执行时**重新**验证权限（跳过缓存）
//   · 定时发布时权限已撤销 ⇒ 禁止执行
//   · 定时发布时账号被禁用 ⇒ 禁止执行
//   · 定时发布时服务不可用 ⇒ 禁止执行
//   · 批量发布逐个平台验证（每个平台各验一次，不是只验一次）
//
// 手法：驱动**真实的** electron/plan-scheduler.js（注入假 store / 执行器 / 闸门），
//        断言调度器在真实执行前确实调用了闸门且尊重其结果。

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { createPlanScheduler } = require('../electron/plan-scheduler');

// ---------- 假 store ----------
function makeStore() {
  const tasks = [{
    id: 'task-1',
    work_id: 'w1',
    platform_id: 'github',
    scheduled_at: '2020-01-01T00:00:00.000Z',
    real_only: 1,
    simulated: 0
  }];
  return {
    tasks: tasks,
    listDuePlanTasks: () => tasks.slice(),
    claimPlanTask: (id) => ({ ok: true, task: tasks.find((t) => t.id === id), run_token: 'tok-' + id }),
    isPlanTaskHeld: () => false,
    checkPlanPublishGuard: () => ({ decision: 'allow' }),
    finishPlanTask: () => ({ ok: true }),
    updatePlanTask: () => ({ ok: true }),
    addPub: () => ({ ok: true }),
    listWorks: () => []
  };
}

/** 收集被执行的真实执行器调用。 */
function makeExecutor(calls) {
  return function (task) {
    calls.push(task && task.id);
    return { ok: true, status: 'ok' };
  };
}

describe('定时发布 · 权限再验证', () => {
  it('真实执行前会调用闸门，且强制跳过缓存', async () => {
    const store = makeStore();
    const calls = [];
    const gateCalls = [];

    const sched = createPlanScheduler({
      getStore: () => store,
      executorKind: 'real',
      realExecutors: { github: makeExecutor(calls) },
      permissionGate: {
        verifyWithRefresh: async (platformId, opts) => {
          gateCalls.push({ platformId: platformId, opts: opts });
          return { allowed: true, permission: 'publish.github' };
        }
      },
      logger: { info() {}, warn() {}, error() {} }
    });

    await sched.scanOnce('2026-01-01T00:00:00.000Z');
    // 等待异步执行链收口
    await new Promise((r) => setTimeout(r, 30));

    expect(gateCalls.length).toBeGreaterThan(0);
    expect(gateCalls[0].platformId).toBe('github');
    // ★ 定时发布必须跳过缓存（每次执行都真连服务端）
    expect(gateCalls[0].opts.skipCache).toBe(true);
    expect(calls.length).toBe(1);
  });

  it('权限被撤销 ⇒ 定时发布不执行', async () => {
    const store = makeStore();
    const calls = [];

    const sched = createPlanScheduler({
      getStore: () => store,
      executorKind: 'real',
      realExecutors: { github: makeExecutor(calls) },
      permissionGate: {
        verifyWithRefresh: async () => ({
          allowed: false,
          reason: 'NO_PERMISSION',
          message: '当前账号没有「GitHub」的发布权限，已阻止联网发布。'
        })
      },
      logger: { info() {}, warn() {}, error() {} }
    });

    await sched.scanOnce('2026-01-01T00:00:00.000Z');
    await new Promise((r) => setTimeout(r, 30));

    // 真实执行器**未被调用**
    expect(calls.length).toBe(0);
  });

  it('账号被禁用 ⇒ 定时发布不执行', async () => {
    const store = makeStore();
    const calls = [];

    const sched = createPlanScheduler({
      getStore: () => store,
      executorKind: 'real',
      realExecutors: { github: makeExecutor(calls) },
      permissionGate: {
        verifyWithRefresh: async () => ({ allowed: false, reason: 'ACCOUNT_DISABLED', message: '账号已被禁用。' })
      },
      logger: { info() {}, warn() {}, error() {} }
    });

    await sched.scanOnce('2026-01-01T00:00:00.000Z');
    await new Promise((r) => setTimeout(r, 30));

    expect(calls.length).toBe(0);
  });

  it('服务不可用 ⇒ 定时发布不执行', async () => {
    const store = makeStore();
    const calls = [];

    const sched = createPlanScheduler({
      getStore: () => store,
      executorKind: 'real',
      realExecutors: { github: makeExecutor(calls) },
      permissionGate: {
        verifyWithRefresh: async () => ({ allowed: false, reason: 'SERVICE_UNAVAILABLE', message: '无法连接账号服务。' })
      },
      logger: { info() {}, warn() {}, error() {} }
    });

    await sched.scanOnce('2026-01-01T00:00:00.000Z');
    await new Promise((r) => setTimeout(r, 30));

    expect(calls.length).toBe(0);
  });

  it('闸门缺失 ⇒ 跳过本层重验（函数级闸门仍兜底），不误伤执行', async () => {
    const store = makeStore();
    const calls = [];

    const sched = createPlanScheduler({
      getStore: () => store,
      executorKind: 'real',
      realExecutors: { github: makeExecutor(calls) },
      // **不注入** permissionGate（模拟「未接入闸门」的降级场景）
      logger: { info() {}, warn() {}, error() {} }
    });

    await sched.scanOnce('2026-01-01T00:00:00.000Z');
    await new Promise((r) => setTimeout(r, 30));

    // 本层跳过，但执行不被阻断 ——
    // 真正的强制保护在发布函数自身（githubPutFile 等永远带闸门）。
    expect(calls.length).toBe(1);
  });

  it('闸门抛错 ⇒ fail-closed，真实发布不执行', async () => {
    const store = makeStore();
    const calls = [];

    const sched = createPlanScheduler({
      getStore: () => store,
      executorKind: 'real',
      realExecutors: { github: makeExecutor(calls) },
      permissionGate: {
        verifyWithRefresh: async () => { throw new Error('boom'); }
      },
      logger: { info() {}, warn() {}, error() {} }
    });

    await sched.scanOnce('2026-01-01T00:00:00.000Z');
    await new Promise((r) => setTimeout(r, 30));

    expect(calls.length).toBe(0);
  });

  it('模拟执行路径**不受**闸门影响（本地模拟不联网）', async () => {
    const store = makeStore();
    store.tasks[0].real_only = 0;      // 走模拟执行器
    store.tasks[0].simulated = 0;
    const mockCalls = [];
    const gateCalls = [];

    const sched = createPlanScheduler({
      getStore: () => store,
      executorKind: 'real',
      realExecutors: { github: makeExecutor([]) },
      mockExecutor: (task) => { mockCalls.push(task && task.id); return { ok: true, status: 'mock' }; },
      permissionGate: {
        verifyWithRefresh: async () => { gateCalls.push(1); return { allowed: true }; }
      },
      logger: { info() {}, warn() {}, error() {} }
    });

    await sched.scanOnce('2026-01-01T00:00:00.000Z');
    await new Promise((r) => setTimeout(r, 30));

    // 模拟执行不需要联网发布 ⇒ 不消耗闸门调用
    expect(mockCalls.length).toBe(1);
    expect(gateCalls.length).toBe(0);
  });
});

describe('批量发布 · 逐个平台验证', () => {
  it('批量发布的每个平台都各自经过闸门（不是只验一次）', () => {
    // 批量发布由渲染层逐平台 dispatch，每个平台各自调用**已加闸门**的 IPC。
    // 这里断言：渲染层的批量分支确实分别调用了不同的发布入口，
    // 且每个入口都受闸门保护（由 publish-permission-wiring.test.js 逐个断言）。
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const lines = html.split(/\r?\n/);

    // rocketGo（批量）与 autoPub（单发）的平台 dispatch
    const batchCalls = [
      'window.api.browserXPublish(',
      'window.api.githubPutFile(',
      'window.api.pubLaunch(',
      'window.api.pubSubmit('
    ];
    for (const call of batchCalls) {
      expect(html, '批量发布应包含 ' + call).toContain(call);
    }

    // 批量循环按平台逐个 dispatch（for 循环里 if(pid===...)）
    const rocketIdx = lines.findIndex((l) => l.includes('window.rocketGo=async function'));
    expect(rocketIdx).toBeGreaterThan(-1);
    const batchWindow = lines.slice(rocketIdx, rocketIdx + 600).join('\n');
    // 至少有多个平台分支
    const branches = [...batchWindow.matchAll(/pid\s*===\s*'([a-z_]+)'/g)].map((m) => m[1]);
    expect(new Set(branches).size, '批量发布应按平台逐个 dispatch').toBeGreaterThan(3);
  });
});
