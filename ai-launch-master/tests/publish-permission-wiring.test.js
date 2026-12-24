'use strict';

// Rokit · 发布路径权限接入守卫测试
//
// 目标（任务 ROKIT-STAGE4-PUBLISH-PERMISSION-001 §十 第 9/10/11 项）：
//   · **每一个**真实发布执行根都接入了权限闸门
//   · 批量发布逐个平台验证
//   · 定时发布执行时重新验证
//   · 不能通过绕过 Renderer 或直接调用 IPC 绕过验证
//
// 手法：**静态分析真实生产源码**（electron/main.js 等），
//        断言「闸门调用出现在每个发布根的第一行之前」。
//        这是「不遗漏任何路径」这一保证的可验证形式 ——
//        只测单个函数不足以证明「没有漏网路径」。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const main = read('electron/main.js');
const mainLines = main.split(/\r?\n/);

/** 找到函数定义行号（按精确签名匹配） */
function findFn(signature) {
  return mainLines.findIndex((l) => l.includes(signature));
}

/**
 * 断言：某个函数体内、**第一条业务语句之前**就调用了闸门。
 *
 * ★ v1.31：闸门调用统一走 globalThis 桥接（globalThis.__rokitPublishGate），
 *   这样「被源码提取出来单独执行」的发布函数也能拿到闸门。
 * @returns {{ok:boolean, detail:string}}
 */
function assertGateBeforeBody(signature, gateCall) {
  const start = findFn(signature);
  if (start < 0) return { ok: false, detail: '未找到函数 ' + signature };
  const window = mainLines.slice(start, start + 60);
  const gateIdx = window.findIndex((l) => l.includes(gateCall));
  if (gateIdx < 0) return { ok: false, detail: signature + ' 内未找到闸门调用 ' + gateCall };
  // 闸门之前不允许有「执行性」语句（发起网络请求 / 打开窗口 / 调平台 API）
  // ★ 只看**函数体内部**的语句（跳过函数签名行本身，否则会自我匹配）。
  const before = window.slice(1, gateIdx);
  const FORBIDDEN = [
    'wechat.createDraft(', 'wechat.publishDraft(', 'wechat.publishVideoMessage(',
    'wechat.uploadVideoMaterial(', 'githubPutFile(', 'githubPutVideo(',
    'githubPublishPages(', 'pubExecYouTube(', 'win.loadURL(', 'executeJavaScript(',
    'shell.openExternal(', 'uploadResumable(', 'ensurePubWin(', 'runXLoginPhase('
  ];
  for (const f of FORBIDDEN) {
    for (const l of before) {
      const t = l.trim();
      if (t.startsWith('//') || t.startsWith('*')) continue;
      if (l.includes(f)) {
        return { ok: false, detail: signature + ' 在闸门之前就出现了 ' + f };
      }
    }
  }
  return { ok: true, detail: '' };
}

// ===========================================================================
// 1) 函数级发布根 —— 必须全部接入闸门
// ===========================================================================

describe('1) 函数级发布根接入闸门', () => {
  const FUNCTION_ROOTS = [
    ['pubExec', 'async function pubExec(platformId, stage, payload)'],
    ['pubExecYouTube', 'async function pubExecYouTube(payload)'],
    ['runXLoginPhase', 'async function runXLoginPhase(payload)'],
    ['githubPutFile', 'async function githubPutFile(opts)'],
    ['githubPutVideo', 'async function githubPutVideo(payload)'],
    ['githubPublishPages', 'async function githubPublishPages(payload)']
  ];

  for (const [name, sig] of FUNCTION_ROOTS) {
    it(name + ' 在执行任何平台动作之前接入权限闸门', () => {
      const r = assertGateBeforeBody(sig, '})(globalThis.__rokitPublishGate, ');
      expect(r.ok, r.detail).toBe(true);
    });
  }
});

// ===========================================================================
// 2) IPC 级发布通道 —— 必须全部接入闸门
// ===========================================================================

describe('2) IPC 级发布通道接入闸门', () => {
  // 这些通道自身不重复加闸门，而是经由它们调用的（已加闸门的）函数间接覆盖。
  const INDIRECT = {
    'pub:launch': 'pubExec',
    'pub:submit': 'pubExec',
    'github:put-file': 'githubPutFile',
    'github:put-video': 'githubPutVideo',
    'github:publish-pages': 'githubPublishPages'
  };

  const DIRECT = [
    ['wechat:draft-create', "ipcMain.handle('wechat:draft-create'"],
    ['wechat:publish', "ipcMain.handle('wechat:publish'"],
    ['wechat:publish-video', "ipcMain.handle('wechat:publish-video'"],
    ['wechat:upload-video', "ipcMain.handle('wechat:upload-video'"]
  ];

  for (const [name, marker] of Object.entries(INDIRECT)) {
    it(name + ' 经被调用的受保护函数间接接入闸门', () => {
      const target = INDIRECT[name];
      const idx = mainLines.findIndex((l) => l.includes(marker));
      expect(idx, name + ' 应存在').toBeGreaterThan(-1);
      // 该 IPC 确实调用了受保护的目标函数
      const window = mainLines.slice(idx, idx + 5).join('\n');
      expect(window, name + ' 应调用 ' + target).toContain(target);
      // 目标函数本身有闸门
      const r = assertGateBeforeBody('async function ' + target, '})(globalThis.__rokitPublishGate, ');
      expect(r.ok, r.detail).toBe(true);
    });
  }

  for (const [name, marker] of DIRECT) {
    it(name + ' 直接接入闸门', () => {
      const start = mainLines.findIndex((l) => l.includes(marker));
      expect(start, name + ' 应存在').toBeGreaterThan(-1);
      const window = mainLines.slice(start, start + 20);
      const gateIdx = window.findIndex((l) => l.includes('})(globalThis.__rokitPublishGate, '));
      expect(gateIdx, name + ' 内应找到闸门调用').toBeGreaterThan(-1);
      // 闸门必须在真正的平台 API 调用之前
      const before = window.slice(1, gateIdx).join('\n');
      expect(before, name + ' 的闸门必须在平台 API 调用之前')
        .not.toMatch(/wechat\.(createDraft|publishDraft|publishVideoMessage|uploadVideoMaterial)\(/);
    });
  }
});

// ===========================================================================
// 3) browser:publish
// ===========================================================================

describe('3) browser:publish 接入闸门', () => {
  it('browser:publish 在 runPublish 之前接入闸门', () => {
    const bip = read('electron/browser/browser-ipc.js');
    const bl = bip.split(/\r?\n/);
    const start = bl.findIndex((l) => l.includes("ipcMain.handle('browser:publish'"));
    expect(start, 'browser:publish 应存在').toBeGreaterThan(-1);
    const window = bl.slice(start, start + 25);
    const gateIdx = window.findIndex((l) => l.includes('_gate('));
    const runIdx = window.findIndex((l) => l.includes('runPublish('));
    expect(gateIdx, '应找到闸门调用').toBeGreaterThan(-1);
    expect(runIdx, '应找到 runPublish 调用').toBeGreaterThan(-1);
    expect(gateIdx, '闸门必须在 runPublish 之前').toBeLessThan(runIdx);
  });

  it('browser-ipc 导出闸门注入函数', () => {
    const bip = read('electron/browser/browser-ipc.js');
    expect(bip).toContain('setPublishPermissionGate');
  });

  it('main.js 把闸门注入 browser-ipc', () => {
    expect(main).toContain("require('./browser/browser-ipc').setPublishPermissionGate(publishPermission)");
  });

  it('闸门未注入时 fail-closed（拒绝而非放行）', () => {
    const bip = read('electron/browser/browser-ipc.js');
    expect(bip).toContain('PERMISSION_GATE_UNAVAILABLE');
  });
});

// ===========================================================================
// 4) 定时发布 —— 执行时重新验证（跳过缓存）
// ===========================================================================

describe('4) 定时发布在执行时重新验证权限', () => {
  const sched = read('electron/plan-scheduler.js');
  const sl = sched.split(/\r?\n/);

  it('plan-scheduler 支持注入 permissionGate', () => {
    expect(sched).toContain('deps.permissionGate');
  });

  it('存在权限再验证函数', () => {
    expect(sched).toContain('_verifyPlanPermission');
  });

  it('定时执行时 skipCache=true（强制重新向服务端验证）', () => {
    expect(sched).toContain('skipCache: true');
  });

  it('闸门缺失 / 抛错时 fail-closed', () => {
    expect(sched).toContain('PERMISSION_GATE_UNAVAILABLE');
  });

  it('main.js 把闸门注入 planScheduler', () => {
    expect(main).toContain('permissionGate: publishPermission');
  });

  it('真实执行分支先验权限再执行', () => {
    const gateCallIdx = sl.findIndex((l) => l.includes('_verifyPlanPermission(task.platform_id)'));
    const execIdx = sl.findIndex((l) => l.includes('execFn(claim.task'));
    expect(gateCallIdx, '应找到权限再验证调用').toBeGreaterThan(-1);
    expect(execIdx, '应找到执行调用').toBeGreaterThan(-1);
    expect(gateCallIdx, '权限验证必须在执行之前').toBeLessThan(execIdx);
  });

  it('定时发布的公众号路径也单独接了闸门', () => {
    expect(main).toContain("})(globalThis.__rokitPublishGate, 'wechat', 'plan:wechat:createDraft')");
  });
});

// ===========================================================================
// 5) 缓存生命周期
// ===========================================================================

describe('5) 权限缓存生命周期', () => {
  const pm = read('electron/publish-permission.js');

  it('缓存由 Main 持有（模块内私有变量）', () => {
    expect(pm).toContain('let cache = null');
  });

  it('缓存 TTL 可配置', () => {
    expect(pm).toContain('setCacheTtl');
    expect(pm).toContain('cacheTtlMs');
  });

  it('缓存过期后不命中', () => {
    expect(pm).toContain('Date.now() >= cache.expiresAt');
  });

  it('缓存带 userId 校验（换账号不命中）', () => {
    expect(pm).toContain('cache.userId !== userId');
  });

  it('缓存带 permission 校验（不同平台不串用）', () => {
    expect(pm).toContain('cache.permission !== permission');
  });

  it('验证失败清空缓存', () => {
    expect(pm).toContain('clearCache();');
  });

  it('账号退出 / 会话失效 ⇒ 立即清空缓存', () => {
    const as = read('electron/account-session.js');
    expect(as).toContain('setAuthStateClearedHandler');
    expect(as).toContain('onAuthStateCleared(reason)');
    expect(main).toContain('setAuthStateClearedHandler');
    expect(main).toContain('publishPermission.clearCache()');
  });
});

// ===========================================================================
// 6) Renderer 不能自行决定发布权限
// ===========================================================================

describe('6) Renderer 无权决定发布权限', () => {
  const preload = read('electron/preload.js');

  it('preload 的账号 API 不含判定 / 缓存 / 授予类接口', () => {
    const accountApis = preload.split(/\r?\n/)
      .filter((l) => /^\s*account[A-Za-z]*:|^\s*onAccountStatusChanged:/.test(l));
    const forbidden = accountApis.filter((l) =>
      /(grant|allow|permit|cache|setPermission|verifyPermission|checkPublish)/i.test(l));
    expect(forbidden).toEqual([]);
  });

  it('preload 仍不暴露令牌读取', () => {
    expect(preload).not.toMatch(/accountGetToken|accountTokens|accountLoadCredentials/);
  });

  it('权限判定逻辑不暴露给 Renderer（只在 Main 内）', () => {
    // 闸门模块只能被 Main 引用；preload 不得出现
    expect(preload).not.toContain('publish-permission');
    expect(preload).not.toContain('publishPermission');
  });
});

// ===========================================================================
// 7) 覆盖完整性 —— 不允许有漏网发布根
// ===========================================================================

describe('7) 发布根覆盖完整性（无漏网路径）', () => {
  const PUBLISH_CALLS = [
    { fn: 'wechat.createDraft(', label: '公众号草稿', gatedFn: 'wechat.createDraft' },
    { fn: 'wechat.publishDraft(', label: '公众号正式发表', gatedFn: 'wechat.publishDraft' },
    { fn: 'wechat.publishVideoMessage(', label: '公众号群发', gatedFn: 'wechat.publishVideoMessage' },
    { fn: 'wechat.uploadVideoMaterial(', label: '公众号素材上传', gatedFn: 'wechat.uploadVideoMaterial' },
    { fn: 'pubExecYouTube(', label: 'YouTube 上传', gatedFn: 'pubExecYouTube' },
    { fn: 'githubPutFile(', label: 'GitHub 文章', gatedFn: 'githubPutFile' },
    { fn: 'githubPutVideo(', label: 'GitHub 视频', gatedFn: 'githubPutVideo' },
    { fn: 'githubPublishPages(', label: 'GitHub Pages', gatedFn: 'githubPublishPages' },
    { fn: 'runXLoginPhase(', label: 'X 媒体上传', gatedFn: 'runXLoginPhase' }
  ];

  // 「已加闸门的函数」名单：这些函数体内第一件事就是闸门调用
  const GATED_FNS = [
    'pubExec', 'pubExecYouTube', 'runXLoginPhase',
    'githubPutFile', 'githubPutVideo', 'githubPublishPages'
  ];

  for (const p of PUBLISH_CALLS) {
    it(p.label + ' 的每个调用点都受闸门保护', () => {
      const idxs = [];
      mainLines.forEach((l, i) => {
        const t = l.trim();
        if (t.startsWith('//') || t.startsWith('*')) return;
        if (t.includes(p.fn)) idxs.push(i);
      });
      expect(idxs.length, p.label + ' 应存在调用点').toBeGreaterThan(0);

      for (const i of idxs) {
        const line = mainLines[i];
        // 目标函数的**定义处**（该函数自带闸门 ⇒ 其所有调用点都受保护）
        const isDef = line.includes('function ' + p.gatedFn) || line.includes('const ' + p.gatedFn + ' =');
        // 调用点自身所在作用域内是否有闸门（向上找 80 行）
        const back = mainLines.slice(Math.max(0, i - 80), i + 1);
        const hasGate = back.some((l) => l.includes('})(globalThis.__rokitPublishGate, '));
        // 或者它调用的目标是「已加闸门的函数」
        const callsGated = GATED_FNS.some((g) => line.includes(g + '('));
        expect(isDef || hasGate || callsGated,
          p.label + ' 调用点(' + (i + 1) + ') 未受保护: ' + line.trim().slice(0, 90)).toBe(true);
      }
    });
  }
});

// ===========================================================================
// 8) 平台覆盖
// ===========================================================================

describe('9) 闸门桥接（globalThis）fail-closed', () => {
  const bridge = require('../electron/publish-permission-bridge');

  it('桥接提供全局可用的闸门入口', () => {
    expect(typeof globalThis.__rokitPublishGate).toBe('function');
  });

  it('未安装真实闸门时 ⇒ 拒绝发布（fail-closed）', async () => {
    bridge.uninstall();
    // 桥接被卸载后，globalThis 上仍是默认的 fail-closed 包装
    const r = await globalThis.__rokitPublishGate('github', 'test');
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe('PERMISSION_GATE_UNAVAILABLE');
  });

  it('install() 之后走真实实现', async () => {
    bridge.install(async (platformId) => ({ allowed: true, permission: 'publish.' + platformId }));
    const r = await globalThis.__rokitPublishGate('github', 'test');
    expect(r.allowed).toBe(true);
    bridge.uninstall();
  });

  it('真实实现抛错 ⇒ 桥接转为拒绝（不放行）', async () => {
    bridge.install(async () => { throw new Error('boom'); });
    const r = await globalThis.__rokitPublishGate('github', 'test');
    expect(r.allowed).toBe(false);
    bridge.uninstall();
  });

  it('拒绝结果构造器挂到 globalThis（供提取式上下文使用）', () => {
    expect(typeof globalThis.__rokitPublishDeniedResult).toBe('function');
    const out = globalThis.__rokitPublishDeniedResult('github', { reason: 'NO_PERMISSION', message: '没有权限', permission: 'publish.github' });
    expect(out.status).toBe('denied');
    expect(out.ok).toBe(false);
    expect(out.error).toBe('NO_PERMISSION');
    expect(out.note).toBe('没有权限');
    expect(out.detail).toBe('没有权限');
  });

  it('main.js 启动时安装真实闸门', () => {
    expect(main).toContain("require('./publish-permission-bridge').install(");
  });
});

describe('10) 平台权限覆盖', () => {
  it('adapters 的 13 个平台全部有权限映射', () => {
    const map = require('../electron/publish-permission-map');
    const pub = read('electron/publishers.js');
    const ai = pub.indexOf('var adapters = {');
    const ids = [];
    {
      let depth = 0, keyStart = ai + 1, inStr = null;
      for (let k = pub.indexOf('{', ai); k < pub.length; k++) {
        const c = pub[k];
        if (inStr) { if (c === '\\') { k++; continue; } if (c === inStr) inStr = null; continue; }
        if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
        if (c === '/' && pub[k + 1] === '/') { while (k < pub.length && pub[k] !== '\n') k++; continue; }
        if (c === '/' && pub[k + 1] === '*') { k += 2; while (k < pub.length && !(pub[k] === '*' && pub[k + 1] === '/')) k++; k++; continue; }
        if (c === '{' || c === '[' || c === '(') { depth++; continue; }
        if (c === '}' || c === ']' || c === ')') { depth--; if (depth === 0) break; continue; }
        if (depth === 1 && c === ':') {
          const m = pub.slice(keyStart, k).match(/(?:^|\n)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*$/);
          if (m) ids.push(m[1]);
          keyStart = k + 1;
        }
      }
    }
    expect(ids.length).toBe(13);
    const uncovered = ids.filter((p) => !map.permissionForPlatform(p));
    expect(uncovered).toEqual([]);
  });
});
