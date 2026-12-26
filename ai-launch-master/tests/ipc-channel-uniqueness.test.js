// Rokit · IPC 通道唯一性回归测试
//
// 任务 ROKIT-REAL-DEVICE-TEST-BOOTSTRAP-FIX-001 §5。
//
// ★ 背景：阶段 6 的 `electron/message-ipc.js` 注册了 `feedback:list`
//   （账号反馈工单），与旧版 AI 反馈的 `electron/feedback-ipc.js`
//   的 `feedback:list`（**同名**）冲突。
//   Electron 的 `ipcMain.handle` 对同一通道**只允许注册一次**，
//   第二次注册抛「Attempted to register a second handler for 'feedback:list'」
//   ⇒ 应用在 `app.whenReady()` 之前抛异常退出，**窗口永不出现**（实机启动阻塞）。
//
// ★ 本测试锁定三件事：
//   1. **全仓 IPC 通道全局唯一**（静态扫描所有 `ipcMain.handle` 注册点）；
//   2. 旧 AI 反馈通道已改名到 `feedback:legacy-ai:*` 命名空间，
//      **不再**与阶段 6 的 `feedback:list` 冲突；
//   3. 阶段 6 的消息中心 `feedback:list` 实现**原样保留**且行为正确。
//
// ★ 额外锁定：preload 的 `window.api` 键**不得重名**
//   （重名会让后者静默覆盖前者 —— 这是本缺陷的第二个表现）。

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ELEC = path.join(ROOT, 'electron');

/** 收集所有 `ipcMain.handle('channel'` 注册点。 */
function collectRegistrations() {
  const files = fs.readdirSync(ELEC).filter((f) => f.endsWith('.js'));
  const regs = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(ELEC, f), 'utf8');
    // ★ 解析本文件内的通道命名空间常量（如 `const LEGACY_NS = 'feedback:legacy-ai'`），
    //   以便识别用常量拼接出来的通道名（否则静态扫描会漏掉它们）。
    const nsRe = /const\s+([A-Z_][A-Z0-9_]*)\s*=\s*'([^']+)'/g;
    const namespaces = {};
    let nm;
    while ((nm = nsRe.exec(src))) namespaces[nm[1]] = nm[2];

    const re = /ipcMain\.handle\(\s*(?:'([^']+)'|([A-Z_][A-Z0-9_]*)\s*\+\s*'([^']+)')/g;
    let m;
    while ((m = re.exec(src))) {
      let channel;
      if (m[1] !== undefined) {
        channel = m[1];
      } else {
        const ns = namespaces[m[2]];
        channel = ns === undefined ? `${m[2]}+${m[3]}` : ns + m[3];
      }
      regs.push({ file: f, channel, line: src.slice(0, m.index).split('\n').length });
    }
  }
  return regs;
}

/** 收集 preload 的 `window.api` 键。 */
function collectPreloadKeys() {
  const src = fs.readFileSync(path.join(ELEC, 'preload.js'), 'utf8');
  const re = /^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s*:/gm;
  const keys = [];
  let m;
  while ((m = re.exec(src))) {
    keys.push({ key: m[1], line: src.slice(0, m.index).split('\n').length });
  }
  return keys;
}

describe('IPC 通道唯一性（启动阻塞回归守卫）', () => {
  it('R1 · ★ 全仓 ipcMain.handle 注册的通道**全局唯一**', () => {
    const regs = collectRegistrations();
    const seen = new Map();
    const dups = [];
    for (const r of regs) {
      if (seen.has(r.channel)) {
        dups.push(
          `${r.channel}: ${seen.get(r.channel).file}:${seen.get(r.channel).line} 与 ${r.file}:${r.line}`
        );
      } else {
        seen.set(r.channel, r);
      }
    }
    expect(dups).toEqual([]);
    expect(regs.length).toBeGreaterThan(100);
  });

  it('R2 · ★ 旧版 AI 反馈通道已改名到 feedback:legacy-ai:* 命名空间', () => {
    const regs = collectRegistrations();
    const channels = regs.map((r) => r.channel);
    for (const suffix of [':collect', ':analyze', ':list', ':list-clusters', ':summarize']) {
      expect(channels).toContain('feedback:legacy-ai' + suffix);
    }
    // ★ 旧模块（feedback-ipc.js）**不再**注册未加命名空间的旧通道名。
    //   注意：`feedback:list` 本身**仍存在** —— 那是阶段 6 的账号反馈实现（R3 单独锁定）。
    const legacyFileRegs = regs.filter((r) => r.file === 'feedback-ipc.js');
    for (const old of [
      'feedback:collect',
      'feedback:analyze',
      'feedback:list',
      'feedback:list-clusters',
      'feedback:summarize',
    ]) {
      expect(legacyFileRegs.map((r) => r.channel)).not.toContain(old);
    }
    // 全仓层面：旧的 collect / analyze / list-clusters / summarize 通道名不再存在
    for (const old of [
      'feedback:collect',
      'feedback:analyze',
      'feedback:list-clusters',
      'feedback:summarize',
    ]) {
      expect(channels).not.toContain(old);
    }
  });

  it('R3 · ★ 阶段 6 消息中心的 feedback:list 实现**原样保留**', () => {
    const regs = collectRegistrations();
    const hits = regs.filter((r) => r.channel === 'feedback:list');
    expect(hits).toHaveLength(1);
    // ★ 必须来自阶段 6 的 message-ipc.js（账号反馈工单）
    expect(hits[0].file).toBe('message-ipc.js');
  });

  it('R4 · 阶段 6 消息中心的其余通道仍全部注册', () => {
    const regs = collectRegistrations();
    const channels = regs.map((r) => r.channel);
    for (const ch of [
      'message:list',
      'message:detail',
      'message:unread-count',
      'message:mark-read',
      'message:sync',
      'feedback:list',
      'feedback:detail',
      'feedback:submit',
      'feedback:reply',
    ]) {
      expect(channels).toContain(ch);
    }
  });

  it('R5 · ★ preload 的 window.api 键**无重名**（避免静默覆盖）', () => {
    const keys = collectPreloadKeys();
    const seen = new Map();
    const dups = [];
    for (const k of keys) {
      if (seen.has(k.key)) {
        dups.push(`${k.key}: 行 ${seen.get(k.key)} 与行 ${k.line}`);
      } else {
        seen.set(k.key, k.line);
      }
    }
    expect(dups).toEqual([]);
  });

  it('R6 · preload 同时暴露新旧两套反馈键（不重名）', () => {
    const src = fs.readFileSync(path.join(ELEC, 'preload.js'), 'utf8');
    // 旧 AI 反馈（改名后）
    expect(src).toContain('feedbackLegacyAiList');
    expect(src).toContain('feedback:legacy-ai:list');
    // 阶段 6 账号反馈（原样）
    expect(src).toContain('feedbackList: (payload)');
    expect(src).toContain("ipcRenderer.invoke('feedback:list', payload || {})");
  });

  it('R7 · 旧 AI 反馈的 store 方法仍在（改名不删能力）', () => {
    const store = fs.readFileSync(path.join(ELEC, 'store.js'), 'utf8');
    expect(store).toContain('upsertFeedback(items)');
    expect(store).toContain('listFeedback(workId)');
    expect(store).toContain('listFeedbackClusters(workId)');
  });
});

describe('阶段 6 消息中心调用链（未受影响）', () => {
  it('R8 · 消息中心的 feedback:list 调用走**新的**通道语义（无 workId）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'message-center.js'), 'utf8');
    expect(src).toContain('window.api.feedbackList');
    // ★ 新调用不带 workId（账号反馈按会话用户过滤）
    expect(src).toMatch(/feedbackList\(\{\}\)/);
  });

  it('R9 · 消息中心未引用旧的 AI 反馈键', () => {
    const src = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'message-center.js'), 'utf8');
    expect(src).not.toContain('feedbackLegacyAi');
    expect(src).not.toContain('feedbackCollect');
    expect(src).not.toContain('feedbackAnalyze');
    expect(src).not.toContain('feedbackSummarize');
  });
});
