// Rokit · 手动录屏控制条（独立窗口）
//
// 目的：
//   让「开始 / 暂停·恢复 / 停止」三个按钮**位于 Rokit 主窗口之外**，
//   因此它们永远不会出现在录制画面里（录制对象是用户选择的目标窗口）。
//
// 设计要点：
//   1) 独立 BrowserWindow（frame:false / 小尺寸 / alwaysOnTop）→ 不是主窗口的一部分。
//   2) 窗口标题固定为 `Recorder Controls`（**唯一且稳定**）：主进程据此**精确识别并排除**
//      控制条窗口（目标窗口候选里只排除它，不排除 Rokit 主窗口 —— v1.29 起用户可以录 Rokit 自身）。
//      控制条是悬浮置顶小窗，选它当录制目标会把控制条录进画面，且置顶会挡住被录内容。
//   3) 位置跟随主窗口：贴在主窗口**外侧**（默认右侧；右侧放不下时自动改到左侧），
//      主窗口移动 / 缩放 / 最大化时同步跟随。
//   4) 控制条只与主进程通信；主进程再把动作转发给主窗口的 renderer。
//      控制条自身**不**接触任何录屏 API。
//
// 约束：
//   - 不重复实现录屏服务：拉流 / 保存 / MP4 转码仍复用现有 capture:* 与 demo:* IPC。
//   - 录制状态由主窗口 renderer 持有；本模块只负责展示状态 + 转发点击。

'use strict';

const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');

const logger = (() => {
  try { return require('./logger'); } catch (_e) { return { info() {}, warn() {}, error() {} }; }
})();

// 控制条窗口标题：唯一且稳定，用于主进程**精确识别并排除**控制条窗口
// （不是靠「标题不含 Rokit」这种间接推断 —— v1.29 起不再按标题含 Rokit 过滤）
const CONTROLS_TITLE = 'Recorder Controls';

// 控制条尺寸与间距
//   宽度必须容纳「状态点 + 计时 + 开始 + 暂停·恢复 + 停止」三个按钮**完整显示**
//   （三个按钮文字为 2 个汉字 + 内边距，各约 40px，合计 ~120px；
//     再加状态点 9px、计时 38px、间隔与内边距 ~28px → 最小约 200px）。
//   这里取 232px，确保三个按钮在任何缩放比例下都完整可见（不被裁切）。
const BAR_WIDTH = 232;
const BAR_HEIGHT = 46;
const GAP = 10;

// 窗口状态：IDLE / RECORDING / PAUSED
let controlsWin = null;
let currentState = 'IDLE';
let currentDurationSec = 0;
let attachedMainWindow = null;
let followTimer = null;

// ---------- 窗口代数（generation）----------
// 目的：防止**旧代次**的异步回调作用到**新代次**的窗口上。
// 契约（R6 §1.4 / W-1 ~ W-9）：
//   · 每个控制条窗口实例分配一个单调递增的 gen 令牌；
//   · 所有异步出口（closed / loadFile().then / catch / 状态推送 / 定时器）执行前
//     必须自检 gen === currentControlsGen；
//   · 过期回调**只记日志**，不产生任何副作用；
//   · 资源按代次归属：定时器与主窗口监听器各自记录属于哪一代，
//     旧代次的迟到释放**不得**清掉新代次的资源。
let controlsGenerationState = { counter: 0 };
let currentControlsGen = 0;
// 已释放过的代次（幂等标记）：重复释放不产生二次副作用。
const releasedControlsGens = new Set();
// 兜底轮询定时器与主窗口跟随监听器各自归属的代次。
let followTimerGen = 0;
let attachedMainWindowGen = 0;
// 控制条跟随主窗口的 5 个事件（W-5：关闭路径必须解绑）
const FOLLOW_EVENTS = ['move', 'resize', 'maximize', 'unmaximize', 'restore'];

// ---------- 位置计算 ----------

// 计算控制条应放置的位置（贴在主窗口外侧）。
// 优先主窗口右侧；右侧空间不足时改到左侧；两侧都不够时贴在顶部外侧。
function computePosition(mainBounds) {
  if (!mainBounds) return null;
  const display = (screen && typeof screen.getDisplayMatching === 'function')
    ? screen.getDisplayMatching(mainBounds)
    : null;
  const area = display && display.workArea ? display.workArea : null;
  const b = {
    x: Math.round(mainBounds.x || 0),
    y: Math.round(mainBounds.y || 0),
    width: Math.round(mainBounds.width || 0),
    height: Math.round(mainBounds.height || 0)
  };
  const rightX = b.x + b.width + GAP;
  const leftX = b.x - GAP - BAR_WIDTH;
  const fitsRight = !area || (rightX + BAR_WIDTH <= area.x + area.width);
  const fitsLeft = !area || (leftX >= area.x);
  if (fitsRight) {
    // 垂直居中于主窗口
    const y = b.y + Math.max(0, Math.round((b.height - BAR_HEIGHT) / 2));
    return { x: rightX, y: y };
  }
  if (fitsLeft) {
    const y = b.y + Math.max(0, Math.round((b.height - BAR_HEIGHT) / 2));
    return { x: leftX, y: y };
  }
  // 两侧都放不下 → 贴在顶部外侧
  return { x: b.x, y: Math.max(0, b.y - GAP - BAR_HEIGHT) };
}

// 同步控制条位置到主窗口外侧
function syncPosition() {
  if (!controlsWin || controlsWin.isDestroyed()) return;
  const main = attachedMainWindow && !attachedMainWindow.isDestroyed()
    ? attachedMainWindow
    : (BrowserWindow.getAllWindows() || []).find(function (w) {
        if (!w || w.isDestroyed()) return false;
        const t = (typeof w.getTitle === 'function' ? w.getTitle() : '') || '';
        return /rokit/i.test(t) && w !== controlsWin;
      });
  if (!main) return;
  let bounds = null;
  try { bounds = main.getBounds(); } catch (_e) { bounds = null; }
  if (!bounds) return;
  const pos = computePosition(bounds);
  if (!pos) return;
  try {
    if (controlsWin.isMaximized()) controlsWin.unmaximize();
    controlsWin.setPosition(pos.x, pos.y, false);
  } catch (_e) { /* 窗口已销毁 */ }
}

// ---------- 状态同步 ----------

// gen：可选参数，表示"调用方属于哪一代"。
//   过期代次的推送**只记日志**，绝不打到当前窗口（R-4 / W-6）。
//   不传 gen 的调用方（如 IPC 处理器）视为"当前代次"的合法推送者。
function pushState(state, durationSec, gen) {
  currentState = state || 'IDLE';
  if (typeof durationSec === 'number') currentDurationSec = durationSec;
  if (!controlsWin || controlsWin.isDestroyed()) return;
  if (typeof gen === 'number' && gen !== currentControlsGen) {
    try {
      logger.warn('[recorder-controls] 状态推送被丢弃（代次已过期）', { gen: gen, current: currentControlsGen });
    } catch (_e) {}
    return;
  }
  try {
    controlsWin.webContents.send('recorder-controls:state', {
      state: currentState,
      durationSec: currentDurationSec
    });
  } catch (_e) { /* 忽略发送失败 */ }
}

// ---------- 窗口代数与资源释放 ----------

// 返回单调递增的 generation 令牌（W-1）。
function nextControlsGeneration() {
  controlsGenerationState.counter += 1;
  return controlsGenerationState.counter;
}

// 守卫：gen 必须仍是当前代次，且全局引用仍指向同一个窗口对象。
function isCurrentControlsGeneration(gen, win) {
  if (typeof gen !== 'number' || gen !== currentControlsGen) return false;
  if (!win || controlsWin !== win) return false;
  return true;
}

// 挂载主窗口跟随监听器（W-5 的挂载侧）。
function attachFollowListeners(main) {
  if (!main || typeof main.on !== 'function') return false;
  try {
    if (typeof main.isDestroyed === 'function' && main.isDestroyed()) return false;
  } catch (_e) { return false; }
  try {
    for (let i = 0; i < FOLLOW_EVENTS.length; i++) {
      main.on(FOLLOW_EVENTS[i], syncPosition);
    }
    return true;
  } catch (_e) {
    return false;
  }
}

// 解绑主窗口跟随监听器（W-5 的解绑侧）——关闭路径必须调用。
//   返回值语义：true = 已解绑，或本就无需解绑；
//                false = 解绑过程出错（残留必须被记录，不得伪装成功）。
function detachFollowListeners(main) {
  if (!main || typeof main.removeListener !== 'function') return true;
  try {
    if (typeof main.isDestroyed === 'function' && main.isDestroyed()) return true;
  } catch (_e) { return true; }
  try {
    for (let i = 0; i < FOLLOW_EVENTS.length; i++) {
      main.removeListener(FOLLOW_EVENTS[i], syncPosition);
    }
    return true;
  } catch (_e) {
    return false;
  }
}

// 幂等的资源释放（R6 §1.3 / W-4 / W-5 / W-7）：
//   · 关闭路径显式 clearInterval(followTimer) 并置 null（**不依赖轮询自愈**）；
//   · 解绑主窗口上的 5 个跟随监听器；
//   · 清全局引用前做身份校验（全局引用 === win 且 gen === 当前代次）；
//   · 资源按代次归属：旧代次的迟到释放不会清掉新代次的定时器与监听器；
//   · 重复释放不产生二次副作用（releasedControlsGens 记录已释放的代次）；
//   · 清理失败保留残留并记录状态，**不伪装成功**。
function releaseControlsResources(win, gen) {
  const key = typeof gen === 'number' ? gen : 0;
  if (releasedControlsGens.has(key)) {
    return {
      released: false, reason: 'already-released', gen: key,
      timerCleared: false, listenersDetached: false, referenceCleared: false, errors: []
    };
  }
  const result = {
    released: false, reason: 'released', gen: key,
    timerCleared: false, listenersDetached: false, referenceCleared: false, errors: []
  };

  // 1) 兜底轮询定时器（只清属于本代次的那一个）
  try {
    if (followTimer && followTimerGen === gen) {
      clearInterval(followTimer);
      followTimer = null;
      followTimerGen = 0;
      result.timerCleared = true;
    }
  } catch (e) {
    result.errors.push(String((e && e.message) || e));
  }

  // 2) 主窗口跟随监听器（只解绑属于本代次的那一组）
  try {
    if (attachedMainWindow && attachedMainWindowGen === gen) {
      const detached = detachFollowListeners(attachedMainWindow);
      if (detached === false) {
        // 解绑失败 → 保留残留与引用（**不伪装成功**），以便后续重试
        result.errors.push('detach-follow-listeners-failed');
      } else {
        result.listenersDetached = true;
        attachedMainWindow = null;
        attachedMainWindowGen = 0;
      }
    }
  } catch (e) {
    result.errors.push(String((e && e.message) || e));
  }

  // 3) 全局引用（身份校验式置空）
  try {
    if (controlsWin === win && gen === currentControlsGen) {
      controlsWin = null;
      currentState = 'IDLE';
      currentDurationSec = 0;
      result.referenceCleared = true;
    }
  } catch (e) {
    result.errors.push(String((e && e.message) || e));
  }

  if (result.errors.length) {
    // 失败 → 记录残留与状态，**不**把该代次标记为已释放（允许后续重试）
    try {
      logger.warn('[recorder-controls] 资源释放存在残留（不伪装成功）', { gen: key, errors: result.errors });
    } catch (_e) {}
    result.reason = 'release-incomplete';
    return result;
  }

  releasedControlsGens.add(key);
  result.released = true;
  return result;
}

// ---------- 窗口创建 ----------

// opts.focus === false ⇒ 只显示、**不抢焦点**（录屏开始前刚把目标窗口激活到前台，
//   控制条不得把焦点从目标窗口抢回来；其余调用点行为不变）
function createControlsWindow(mainWindow, opts) {
  const focus = !(opts && opts.focus === false);
  if (controlsWin && !controlsWin.isDestroyed()) {
    attachedMainWindow = mainWindow || attachedMainWindow;
    syncPosition();
    try {
      if (focus) { controlsWin.show(); controlsWin.focus(); }
      else { controlsWin.showInactive(); }
    } catch (_e) {}
    return controlsWin;
  }
  attachedMainWindow = mainWindow || attachedMainWindow;
  controlsWin = new BrowserWindow({
    width: BAR_WIDTH,
    height: BAR_HEIGHT,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: CONTROLS_TITLE,
    backgroundColor: '#FFFFFF',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'recorder-controls-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  // W-1：每个窗口实例分配一个单调递增的 gen 令牌，并在闭包中捕获 win 与 gen。
  const win = controlsWin;
  const gen = nextControlsGeneration();
  currentControlsGen = gen;

  try { controlsWin.setAlwaysOnTop(true, 'screen-saver'); } catch (_e) {}
  try { controlsWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false }); } catch (_e) {}

  // 控制条绝不能被当成"要录的窗口"（主进程按标题精确排除本窗口）
  try { controlsWin.setTitle(CONTROLS_TITLE); } catch (_e) {}

  // W-2：closed 回调只清理"自己这一代"：
  //   置空全局引用前校验 全局引用 === win 且 gen === 当前代次；
  //   过期代次的 closed **只记日志**，不产生任何副作用。
  win.on('closed', function () {
    if (controlsWin === win && gen === currentControlsGen) {
      controlsWin = null;
      currentState = 'IDLE';
      currentDurationSec = 0;
    } else {
      try {
        logger.warn('[recorder-controls] 忽略过期代次的 closed 回调', { gen: gen, current: currentControlsGen });
      } catch (_e) {}
    }
    // 释放本代次的资源（幂等；与 hideControls 的释放路径互不冲突）
    releaseControlsResources(win, gen);
  });

  // 主窗口移动 / 缩放 / 最大化 → 控制条跟随
  //   （W-5：挂载侧 attachFollowListeners；关闭路径必须 detachFollowListeners）
  const main = attachedMainWindow;
  if (main && !main.isDestroyed()) {
    attachFollowListeners(main);
    attachedMainWindowGen = gen;
  }
  // 兜底轮询：某些情况下 move/resize 事件不触发
  if (followTimer) { clearInterval(followTimer); followTimer = null; }
  followTimerGen = gen;
  followTimer = setInterval(function () {
    if (!controlsWin || controlsWin.isDestroyed() || !isCurrentControlsGeneration(gen, controlsWin)) {
      if (followTimer && followTimerGen === gen) { clearInterval(followTimer); followTimer = null; followTimerGen = 0; }
      return;
    }
    syncPosition();
  }, 500);

  // W-3：loadFile() 的 then / catch 回调先校验 gen，过期只记诊断。
  win.loadFile(path.join(__dirname, 'recorder-controls.html')).then(function () {
    if (!isCurrentControlsGeneration(gen, win)) {
      try {
        logger.warn('[recorder-controls] 忽略过期代次的 loadFile 回调', { gen: gen, current: currentControlsGen });
      } catch (_e) {}
      return;
    }
    syncPosition();
    if (focus) { win.show(); }
    else { try { win.showInactive(); } catch (_e) { win.show(); } }
    // 把当前状态同步给控制条（可能已错过首次推送）
    pushState(currentState, currentDurationSec, gen);
  }).catch(function (err) {
    if (!isCurrentControlsGeneration(gen, win)) {
      try {
        logger.warn('[recorder-controls] 忽略过期代次的 loadFile 失败回调', { gen: gen, current: currentControlsGen });
      } catch (_e) {}
      return;
    }
    logger.warn('[recorder-controls] 载入失败', { error: String(err && err.message || err) });
  });
  return controlsWin;
}

function showControls(mainWindow, opts) {
  createControlsWindow(mainWindow, opts);
}

function hideControls() {
  // R-3：先记录 gen 与 win，再 close —— closed 回调（可能迟到）据此判定自己是否过期；
  //       关闭路径在这里就显式释放资源（幂等，与 closed 里的释放互不冲突）。
  const win = controlsWin;
  const gen = currentControlsGen;
  if (win && !win.isDestroyed()) {
    try { win.close(); } catch (_e) {}
  }
  releaseControlsResources(win, gen);
  controlsWin = null;
  currentState = 'IDLE';
  currentDurationSec = 0;
}

function isVisible() {
  return !!(controlsWin && !controlsWin.isDestroyed() && controlsWin.isVisible());
}

function getState() {
  return currentState;
}

// ---------- IPC 注册 ----------

function registerIpc(ipcMainRef, deps) {
  if (!ipcMainRef || typeof ipcMainRef.handle !== 'function') return;
  const d = deps || {};

  // 控制条 → 主进程：开始 / 暂停 / 恢复 / 停止
  ipcMainRef.handle('recorder-controls:action', function (_e, action) {
    const act = String(action || '');
    if (act !== 'start' && act !== 'pause' && act !== 'resume' && act !== 'stop') {
      return { ok: false, error: 'unknown-action' };
    }
    // 转发给主窗口 renderer（真正执行录屏的一侧）
    const main = d.getMainWindow ? d.getMainWindow() : null;
    if (!main || main.isDestroyed()) return { ok: false, error: 'no-main-window' };
    try {
      main.webContents.send('recorder-controls:command', act);
    } catch (_e) {
      return { ok: false, error: 'send-failed' };
    }
    return { ok: true };
  });

  // 主进程 → 控制条：状态同步
  ipcMainRef.handle('recorder-controls:set-state', function (_e, payload) {
    const p = payload || {};
    pushState(p.state, p.durationSec);
    return { ok: true };
  });

  // 主窗口 renderer → 主进程：显示 / 隐藏控制条
  ipcMainRef.handle('recorder-controls:show', function (_e, payload) {
    const p = payload || {};
    // focus 默认 true（既有行为）；renderer 显式传 { focus:false } 时不抢焦点
    showControls(d.getMainWindow ? d.getMainWindow() : null, { focus: p.focus !== false });
    return { ok: true };
  });
  ipcMainRef.handle('recorder-controls:hide', function () {
    hideControls();
    return { ok: true };
  });
  ipcMainRef.handle('recorder-controls:state', function () {
    return { ok: true, state: currentState, visible: isVisible() };
  });
}

module.exports = {
  registerIpc: registerIpc,
  createControlsWindow: createControlsWindow,
  showControls: showControls,
  hideControls: hideControls,
  isVisible: isVisible,
  getState: getState,
  computePosition: computePosition,
  syncPosition: syncPosition,
  pushState: pushState,
  nextControlsGeneration: nextControlsGeneration,
  isCurrentControlsGeneration: isCurrentControlsGeneration,
  releaseControlsResources: releaseControlsResources,
  attachFollowListeners: attachFollowListeners,
  detachFollowListeners: detachFollowListeners,
  CONTROLS_TITLE: CONTROLS_TITLE,
  BAR_WIDTH: BAR_WIDTH,
  BAR_HEIGHT: BAR_HEIGHT
};
