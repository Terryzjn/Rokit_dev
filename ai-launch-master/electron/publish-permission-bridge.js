'use strict';
// Rokit · 发布权限闸门桥接
//
// ═══ 为什么需要这个「桥」═══
//
// 任务 ROKIT-STAGE4-PUBLISH-PERMISSION-001。
//
// 现状：Electron Main 里的发布函数（pubExec / pubExecYouTube / githubPutFile …）
//   在执行联网发布前必须先过权限闸门。
//
// 约束：项目里有一批**源码提取式测试**（tests/youtube-final-video-publish.test.js 等），
//   它们用 `new Function` 把单个函数从 main.js 源码里抠出来**单独执行**。
//   那种上下文里：
//     · 没有 `require`（ReferenceError: require is not defined）
//     · 没有 main.js 的模块级变量（ReferenceError: xxx is not defined）
//
// 因此闸门不能写成「函数体内直接 require」或「引用 main.js 作用域变量」。
//
// 做法：用一个**极小的全局桥**把闸门挂到 globalThis 上：
//   · main.js 启动时调用 install() 把真正的闸门装上去；
//   · 发布函数通过 `globalThis.__rokitPublishGate` 取用；
//   · 桥接本身是 **fail-closed** 的：取不到闸门 ⇒ 拒绝发布，绝不放行。
//
// 安全影响：globalThis 只在 Main 进程内存在（Renderer 是独立上下文），
//   且桥上只有「校验」能力，没有「放行」能力 —— Renderer 无法通过它绕过验证。

/** 桥接键名。 */
const BRIDGE_KEY = '__rokitPublishGate';

let installed = null;

/**
 * 默认（未安装真实闸门时）的 fail-closed 包装。
 *
 * ★ 模块被 require 时就会装到 globalThis 上 ——
 *   这样「被源码提取出来单独执行」的发布函数，即使没有 main.js 的显式 install，
 *   也能拿到一个**只会拒绝**的闸门（而不是 TypeError）。
 *   真正的闸门由 main.js 启动后 install() 覆盖。
 */
function defaultWrapper(platformId, source) {
  return Promise.resolve({
    allowed: false,
    reason: 'PERMISSION_GATE_UNAVAILABLE',
    code: 'PERMISSION_GATE_UNAVAILABLE',
    permission: '',
    message: '发布权限校验模块不可用，已阻止联网发布。',
    platformId: platformId
  });
}

/**
 * 安装闸门（main.js 启动时调用一次）。
 *
 * 装到 globalThis 上的是一个**自包含**的包装函数：
 *   · 它自己负责「取不到真正的闸门 ⇒ 拒绝」（fail-closed）；
 *   · 因此调用方只需要 `globalThis.__rokitPublishGate(platformId, source)`，
 *     不需要再做类型判断，也不会因为桥未安装而抛 TypeError。
 *
 * @param {function(string,string): Promise<object>} fn 真正的闸门实现
 */
function install(fn) {
  installed = typeof fn === 'function' ? fn : null;
  const wrapper = async function bridgedGate(platformId, source) {
    const real = (typeof globalThis !== 'undefined' && globalThis[BRIDGE_KEY + '.impl']) || installed;
    if (typeof real !== 'function') {
      return {
        allowed: false,
        reason: 'PERMISSION_GATE_UNAVAILABLE',
        code: 'PERMISSION_GATE_UNAVAILABLE',
        permission: '',
        message: '发布权限校验模块不可用，已阻止联网发布。',
        platformId: platformId
      };
    }
    try {
      return await real(platformId, source);
    } catch (e) {
      return {
        allowed: false,
        reason: 'PERMISSION_GATE_UNAVAILABLE',
        code: 'PERMISSION_GATE_UNAVAILABLE',
        permission: '',
        message: '发布权限验证异常，已阻止联网发布。',
        platformId: platformId
      };
    }
  };
  try {
    globalThis[BRIDGE_KEY] = wrapper;
    globalThis[BRIDGE_KEY + '.impl'] = installed;
  } catch (_e) {
    // 某些上下文禁止写 globalThis —— 不影响，installed 仍被记录。
  }
  return wrapper;
}

/**
 * 卸载闸门（测试用）。
 *
 * ★ 卸载后**恢复 fail-closed 的默认包装**（而不是把 globalThis 上的入口删掉）——
 *   这样任何引用 globalThis.__rokitPublishGate 的发布函数仍然拿得到一个
 *   「只会拒绝」的闸门，而不是抛 TypeError。
 */
function uninstall() {
  installed = null;
  try {
    globalThis[BRIDGE_KEY] = defaultWrapper;
    globalThis[BRIDGE_KEY + '.impl'] = null;
  } catch (_e) { /* ignore */ }
}

/**
 * 执行权限校验。
 *
 * ★ fail-closed：闸门不可用 ⇒ 返回「拒绝」，绝不放行。
 *
 * @param {string} platformId
 * @param {string} [source]
 * @returns {Promise<{allowed:boolean, reason:string, permission:string, message:string}>}
 */
async function verify(platformId, source) {
  const fn = (typeof globalThis !== 'undefined' && globalThis[BRIDGE_KEY]) || installed;
  if (typeof fn !== 'function') {
    return {
      allowed: false,
      reason: 'PERMISSION_GATE_UNAVAILABLE',
      code: 'PERMISSION_GATE_UNAVAILABLE',
      permission: '',
      message: '发布权限校验模块不可用，已阻止联网发布。',
      platformId: platformId
    };
  }
  try {
    return await fn(platformId, source);
  } catch (e) {
    return {
      allowed: false,
      reason: 'PERMISSION_GATE_UNAVAILABLE',
      code: 'PERMISSION_GATE_UNAVAILABLE',
      permission: '',
      message: '发布权限验证异常，已阻止联网发布。',
      platformId: platformId
    };
  }
}

module.exports = {
  BRIDGE_KEY: BRIDGE_KEY,
  install: install,
  uninstall: uninstall,
  verify: verify,
  defaultWrapper: defaultWrapper,
  /**
   * 把闸门拒绝结果转换成各发布入口**一致**的返回结构。
   *
   * 不同发布路径原本的返回结构不同（pubExec 用 status/error/note，
   * 微信 API 路径用 ok/error）=> 统一成「都带 status:'denied' + error + note」，
   * 这样 Renderer 只需按 `status === 'denied'` 判断，不必逐路径适配。
   *
   * 放在桥接模块里（而不是 main.js），是为了让「被源码提取出来单独执行」的
   * 发布函数也能构造出结构一致的拒绝结果 —— 它们经 globalThis 拿得到本模块。
   */
  deniedResult: function deniedResult(platformId, gateResult) {
    const note = (gateResult && gateResult.message) || '发布权限验证未通过，已阻止联网发布。';
    return {
      status: 'denied',
      ok: false,
      error: (gateResult && gateResult.reason) || 'PUBLISH_PERMISSION_DENIED',
      permission: (gateResult && gateResult.permission) || '',
      note: note,
      // detail 字段：GitHub 系发布入口在失败分支展示 error + detail，
      //   这里把人类可读原因放进去，保证各入口都能把原因展示给用户。
      detail: note,
      platformId: platformId,
      platformLabel: (gateResult && gateResult.platformLabel) || platformId
    };
  }
};

// ★ 模块加载即装上 fail-closed 的默认闸门 ——
//   保证「任何引用 globalThis.__rokitPublishGate 的发布函数」都不会因为
//   桥未安装而抛 TypeError；未接入真实闸门时一律拒绝发布（fail-closed）。
try {
  if (typeof globalThis !== 'undefined') {
    if (typeof globalThis[BRIDGE_KEY] !== 'function') {
      globalThis[BRIDGE_KEY] = defaultWrapper;
    }
    // 拒绝结果构造器也挂到 globalThis，供提取式上下文使用
    if (typeof globalThis.__rokitPublishDeniedResult !== 'function') {
      globalThis.__rokitPublishDeniedResult = module.exports.deniedResult;
    }
  }
} catch (_e) { /* ignore */ }
