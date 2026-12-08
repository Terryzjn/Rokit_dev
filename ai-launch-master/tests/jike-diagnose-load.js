// 一次性加载诊断：确认 JikePublisher / JikePrepareScript 没有语法错误。
'use strict';

const path = require('path');

function check(name, fn) {
  try {
    const r = fn();
    console.log('OK   ' + name + (r ? '  -> ' + r : ''));
  } catch (e) {
    console.error('FAIL ' + name + '  -> ' + (e && e.stack || e));
    process.exitCode = 1;
  }
}

const root = path.resolve(__dirname, '..');

check('require JikePrepareScript', function () {
  const m = require(path.join(root, 'electron/browser/platforms/jike/JikePrepareScript.js'));
  if (typeof m.buildJikePrepareScript !== 'function') throw new Error('no buildJikePrepareScript');
  const s = m.buildJikePrepareScript({
    contentSelectors: ['[contenteditable="true"]'],
    fillData: { content: '测试' },
    pollIntervalMs: 800, maxAttempts: 15, verifyDelayMs: 800
  });
  if (typeof s !== 'string' || s.indexOf('composer search start') === -1) throw new Error('bad script');
  return s.length + ' chars';
});

check('require JikePublisher (class)', function () {
  const m = require(path.join(root, 'electron/browser/platforms/jike/JikePublisher.js'));
  if (typeof m.JikePublisher !== 'function') throw new Error('no JikePublisher class');
  const inst = new m.JikePublisher();
  if (inst.platformId !== 'jike') throw new Error('bad platformId');
  return 'platformId=' + inst.platformId;
});

check('require JikePublisher (registers in PublisherRegistry)', function () {
  const reg = require(path.join(root, 'electron/browser/PublisherRegistry.js'));
  if (!reg.has('jike')) throw new Error('jike not registered');
  return 'registered';
});

check('JikePublisher 暴露 fillContent / openPlatform / submit', function () {
  const m = require(path.join(root, 'electron/browser/platforms/jike/JikePublisher.js'));
  const inst = new m.JikePublisher();
  for (const k of ['openPlatform', 'fillContent', 'submit', 'fill', 'prepareContent']) {
    if (typeof inst[k] !== 'function') throw new Error('missing method ' + k);
  }
  return 'all 5 methods present';
});

if (process.exitCode === 1) {
  console.error('--- 诊断失败 ---');
} else {
  console.log('--- 诊断通过 ---');
}