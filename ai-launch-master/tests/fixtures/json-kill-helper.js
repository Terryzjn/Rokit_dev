// Rokit · JSON 强杀恢复测试辅助脚本（子进程）
//
// ★ 用途：在**精确的文件操作边界**模拟"进程被强杀"（SIGKILL 语义）。
//   做法：真实调用 store.js 的 JSON 原子落盘序列，但在指定的那一步之后
//        用 process.kill(process.pid, 'SIGKILL') 结束自己 —— 进程立即死亡，
//        不执行任何 finally / exit handler，磁盘上留下真实的中间态。
//
// ★ 绝不访问真实 userData / 生产数据库 / Keytar / OAuth / 用户文件：
//   本脚本只操作命令行传入的**专用临时目录**。
//
// 用法：node <this-file> <mode> <tmpDir> [extra...]
//   mode:
//     'seed'         写出一个已含计划的正式 JSON 文件（正常路径，作为基线）
//     'kill-after-backup'   在"旧文件已改名为 .bak-*、临时文件尚未成为正式文件"之后被杀
//     'kill-after-promote'  在"新文件已成为正式文件、旧备份尚未清理"之后被杀
//     'kill-first-create'   首次创建计划文件时被杀（只有 .tmp-*，无正式文件）
//
// 该脚本**不**打印诊断信息（被杀时来不及）；恢复结果由父进程用新 store 实例读取。

const path = require('path');
const fs = require('fs');
const Module = require('module');

// 强制 store.js 走 JSON 兜底（与 store-json.test.js 同一手法）
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'better-sqlite3' || request === 'node:sqlite') {
    const e = new Error("Cannot find module '" + request + "'");
    e.code = 'MODULE_NOT_FOUND';
    throw e;
  }
  return origLoad.call(this, request, parent, isMain);
};

const mode = String(process.argv[2] || '');
const tmpDir = String(process.argv[3] || '');
if (!tmpDir) { process.exit(2); }
try { fs.mkdirSync(tmpDir, { recursive: true }); } catch (_e) {}

const dbPath = path.join(tmpDir, 'kill.db');
const storeMod = require(path.resolve(__dirname, '..', '..', 'electron', 'store.js'));
const Store = storeMod.Store;

const owner = 'draft_kill';

function stage(id, title) {
  return {
    id: id, title: title, desc: 'd',
    scheduledAt: '2030-01-01T00:00:00.000Z',
    autoPublish: false, platforms: ['github'], copy: {}
  };
}

// 在 fs.renameSync 上按"次数"精确截断落盘序列。
//   序列（见 store.js _planAtomicWriteJson）：
//     rename #1 : 正式文件 -> .bak-*   （旧件被移走）
//     rename #2 : .tmp-*  -> 正式文件   （新件上位）
//   mode=kill-after-backup  => 在 rename #1 之后杀（正式文件缺失、备份在位）
//   mode=kill-after-promote => 在 rename #2 之后杀（新件已是正式文件、备份未清理）
const origRename = fs.renameSync;
let renameCount = 0;
function installRenameTrap(afterCount) {
  fs.renameSync = function (a, b) {
    const res = origRename.call(fs, a, b);
    renameCount++;
    if (renameCount === afterCount) {
      // 进程立即死亡：不执行任何后续语句、finally、exit handler
      process.kill(process.pid, 'SIGKILL');
    }
    return res;
  };
}

if (mode === 'seed') {
  const s = new Store(dbPath);
  s.savePlanStages(owner, [stage('ps_old', '旧计划')]);
  process.exit(0);
}

if (mode === 'kill-after-backup') {
  const s = new Store(dbPath);
  // 先落一次基线（正常），使正式文件存在
  s.savePlanStages(owner, [stage('ps_old', '旧计划')]);
  installRenameTrap(1);
  // 第二次保存：rename #1 把正式文件改名为 .bak-* 之后进程被杀
  s.savePlanStages(owner, [stage('ps_new', '新计划')]);
  process.exit(0);
}

if (mode === 'kill-after-promote') {
  const s = new Store(dbPath);
  s.savePlanStages(owner, [stage('ps_old', '旧计划')]);
  installRenameTrap(2);
  // 第二次保存：rename #2 让新件成为正式文件之后进程被杀（旧备份尚未清理）
  s.savePlanStages(owner, [stage('ps_new', '新计划')]);
  process.exit(0);
}

if (mode === 'kill-first-create') {
  const s = new Store(dbPath);
  // 首次创建：只有 .tmp-* 被写完并校验通过，正式文件此刻还不存在
  installRenameTrap(1);
  s.savePlanStages(owner, [stage('ps_first', '首次计划')]);
  process.exit(0);
}

if (mode === 'kill-first-create-before-promote') {
  // 首次创建、且**临时文件写完但尚未成为正式文件**时被杀：
  //   在 fs.renameSync 被调用**之前**结束进程 => 磁盘上只有完整的 .tmp-*，没有正式文件。
  const origRename2 = fs.renameSync;
  fs.renameSync = function (a, b) {
    // 第一次 rename 就是"临时文件 -> 正式文件"（首次创建没有旧文件要备份）
    process.kill(process.pid, 'SIGKILL');
    return origRename2.call(fs, a, b);
  };
  const s = new Store(dbPath);
  s.savePlanStages(owner, [stage('ps_first', '首次计划')]);
  process.exit(0);
}

if (mode === 'kill-first-create-partial') {
  // 模拟"临时文件只写了一半就被杀"：不通过 store 的完整校验流程，
  // 直接在临时文件写到一半时杀死进程。
  const jsonFile = path.join(tmpDir, 'ai-launch-master-data.json');
  const origWrite = fs.writeSync;
  fs.writeSync = function (fd, data) {
    const buf = Buffer.from(String(data), 'utf8');
    const half = Math.max(1, Math.floor(buf.length / 2));
    const res = origWrite.call(fs, fd, buf.slice(0, half), 0, undefined);
    process.kill(process.pid, 'SIGKILL');
    return res;
  };
  const s = new Store(dbPath);
  s.savePlanStages(owner, [stage('ps_first', '首次计划')]);
  process.exit(0);
}

process.exit(3);
