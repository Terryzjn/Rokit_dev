'use strict';

// safeStorage API 契约守卫
//
// ★ 为什么需要这个测试：
//   项目里的 electron/douyin-credentials.js（既有代码）与 electron/wechat-credential-store.js
//   都依赖 safeStorage。Electron 各版本的 API 形状**不同**：
//     · Electron 36.x：只有**同步**的 encryptString(plainText) -> Buffer / decryptString(Buffer) -> string
//     · 某些版本/变体：只有 encryptStringAsync / decryptStringAsync
//   本模块的实现同时兼容两种（探测式调用），但**生产代码里必须确认当前 Electron 到底提供哪个**，
//   否则会出现「saveStorage 调用不存在的函数」这类运行期崩溃。
//
//   这个测试直接读**已安装的** electron.d.ts，断言：
//     1. 本项目 Electron 版本里 safeStorage 至少提供一种加密方法；
//     2. 生产模块使用的「探测式调用」覆盖了实际存在的那个方法。
//
//   若将来升级 Electron 且 API 形状再变，这个测试会**立刻失败**提醒人，而不是等到用户点保存才炸。

const fs = require('fs');
const path = require('path');

const ELECTRON_ROOT = path.resolve(__dirname, '../node_modules/electron');
const DTS = path.join(ELECTRON_ROOT, 'electron.d.ts');
const SRC = path.resolve(__dirname, '../electron/wechat-credential-store.js');

describe('safeStorage API 契约守卫', () => {
  it('已安装的 electron 包存在且能读到版本号', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ELECTRON_ROOT, 'package.json'), 'utf8'));
    expect(pkg.name).toBe('electron');
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('electron.d.ts 里 safeStorage 至少提供一种加密/解密方法', () => {
    const dts = fs.readFileSync(DTS, 'utf8');
    const hasSync = /encryptString\s*\(plainText:\s*string\):\s*Buffer/.test(dts);
    const hasAsync = /encryptStringAsync\s*\(/.test(dts);
    const hasSyncDec = /decryptString\s*\(encrypted:\s*Buffer\):\s*string/.test(dts);
    const hasAsyncDec = /decryptStringAsync\s*\(/.test(dts);

    // 至少要有**一对**可用的加密/解密方法
    expect(hasSync && hasSyncDec || hasAsync && hasAsyncDec).toBe(true);

    // isEncryptionAvailable 必须存在（任务 §6 依赖它）
    expect(/isEncryptionAvailable\s*\(\):\s*boolean/.test(dts)).toBe(true);
  });

  it('★ 生产模块使用的 safeStorage 调用形状覆盖了本 Electron 版本实际提供的方法', () => {
    const dts = fs.readFileSync(DTS, 'utf8');
    const src = fs.readFileSync(SRC, 'utf8');

    const hasSync = /encryptString\s*\(plainText:\s*string\):\s*Buffer/.test(dts);
    const hasAsync = /encryptStringAsync\s*\(/.test(dts);

    // 生产模块必须**探测式**调用两种形状之一
    const probesSync = /typeof\s+ss\.encryptString\s*===\s*'function'/.test(src);
    const probesAsync = /typeof\s+ss\.encryptStringAsync\s*===\s*'function'/.test(src);
    expect(probesSync || probesAsync).toBe(true);

    // 若本 Electron 提供的是同步 API，生产模块必须探测到它
    if (hasSync) expect(probesSync).toBe(true);
    // 若本 Electron 提供的是异步 API，生产模块必须探测到它
    if (hasAsync) expect(probesAsync).toBe(true);

    // 解密同理
    expect(/typeof\s+ss\.decryptString\s*===\s*'function'/.test(src)).toBe(true);
  });

  it('★ 生产模块**不使用** Electron 36 不存在的 API 作为唯一路径', () => {
    const dts = fs.readFileSync(DTS, 'utf8');
    const src = fs.readFileSync(SRC, 'utf8');
    // 若本 Electron 没有异步变体，生产模块就不能"只"用异步变体
    if (!/encryptStringAsync\s*\(/.test(dts)) {
      // 必须存在同步路径的兜底
      expect(/ss\.encryptString\(/.test(src)).toBe(true);
      expect(/ss\.decryptString\(/.test(src)).toBe(true);
    }
  });
});
