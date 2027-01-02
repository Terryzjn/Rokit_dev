'use strict';

// 真实请求验证驱动（生产链路）：
//   - 复制 SQLite 配置库到隔离临时目录，不写生产库、不读取/输出 API Key 明文
//   - 通过生产 settings-ipc（llm:generate + withMetadata）与生产 llm.chatCompleteDetailed 发出单次请求
//   - 不抓取/记录请求头与原始响应，结果由 llm-result-capture 分层原子落盘
//   - 无论请求成功/失败/异常，都以结果文件为准；不重试、不切换供应商或模型

const fs = require('fs');
const path = require('path');
const appRoot = path.resolve(__dirname, '..');

const {
  runWithResultCapture,
  writeResultAtomic,
  cleanupTempDir,
  sanitize,
  scrubString
} = require('./llm-result-capture.cjs');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.indexOf('--') === 0) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && next.indexOf('--') !== 0) {
        out[key] = next;
        i++;
      } else {
        out[key] = true;
      }
    }
  }
  return out;
}

function errorToObject(err) {
  return {
    name: (err && err.name) || 'Error',
    message: (err && err.message) || String(err),
    code: err && err.code != null ? err.code : null,
    stack: (err && err.stack) || null
  };
}

function summarizeDetailedResult(res) {
  const resp = res && res.response ? res.response : null;
  const reasoning = resp && typeof resp.reasoningContent === 'string' ? resp.reasoningContent : '';
  return {
    ok: !!(res && res.ok),
    provider: res ? res.provider : null,
    request: res ? res.request : null,
    http: res ? res.http : null,
    response: resp ? {
      id: resp.id != null ? resp.id : null,
      object: resp.object != null ? resp.object : null,
      created: resp.created != null ? resp.created : null,
      model: resp.model != null ? resp.model : null,
      content: resp.content != null ? resp.content : null,
      finishReason: resp.finishReason != null ? resp.finishReason : null,
      reasoningContentPresent: reasoning.length > 0,
      reasoningContentLength: reasoning.length,
      usage: resp.usage || null
    } : null,
    identity: res ? res.identity : null,
    error: res ? res.error : null,
    durationMs: res ? res.durationMs : null
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args['result-file']) {
    process.stdout.write('usage: verify-llm-real.cjs --result-file <path> [--source-db <path>] [--work-dir <path>] [--expect-base <url>] [--expect-model <id>]\n');
    process.exitCode = 2;
    return;
  }

  const resultFile = path.resolve(String(args['result-file']));
  const sourceDb = path.resolve(String(args['source-db'] || path.join(appRoot, '.userdata', 'ai-launch-master.db')));
  const workDir = path.resolve(String(args['work-dir'] || path.join(appRoot, '.bs3-tmp', 'llm-real-verify-' + process.pid + '-' + Date.now())));
  const expectBase = String(args['expect-base'] || 'https://api.minimax.cn/v1');
  const expectModel = String(args['expect-model'] || 'MiniMax-M3.1-Flash');

  const Database = require(path.join(appRoot, 'node_modules', 'better-sqlite3'));
  const { Store } = require(path.join(appRoot, 'electron', 'store.js'));
  const { registerSettingsIpc } = require(path.join(appRoot, 'electron', 'settings-ipc.js'));
  const { registerSecretsIpc } = require(path.join(appRoot, 'electron', 'secrets-ipc.js'));
  const secrets = require(path.join(appRoot, 'electron', 'secrets.js'));
  const { chatComplete, chatCompleteDetailed } = require(path.join(appRoot, 'electron', 'llm.js'));

  let store = null;
  let ro = null;

  try {
    fs.mkdirSync(workDir, { recursive: true });
    const dstDb = path.join(workDir, 'ai-launch-master.db');

    // SQLite 在线备份到隔离临时目录，避免驱动写入生产库
    ro = new Database(sourceDb, { readonly: true, fileMustExist: true });
    await ro.backup(dstDb);
    ro.close();
    ro = null;

    store = new Store(dstDb);

    const handlers = new Map();
    const ipcMain = { handle: function (ch, fn) { handlers.set(ch, fn); } };
    registerSettingsIpc(ipcMain, {
      getStore: function () { return store; },
      chatComplete: chatComplete,
      chatCompleteDetailed: chatCompleteDetailed
    });
    registerSecretsIpc(ipcMain, { getStore: function () { return store; }, secrets: secrets });

    const envelope = await runWithResultCapture({
      filePath: resultFile,
      preflight: async function () {
        const settings = await handlers.get('settings:get')(null);
        const status = await handlers.get('secrets:status')(null);
        const base = settings && settings.base_url ? String(settings.base_url) : '';
        const model = settings && settings.model ? String(settings.model) : '';
        const hasApiKey = !!(status && status.hasApiKey);
        const configMatchesExpected = base === expectBase && model === expectModel;
        return {
          ok: configMatchesExpected && hasApiKey,
          storeMode: store.mode || null,
          provider: settings && settings.provider ? settings.provider : null,
          base_url: base || null,
          model: model || null,
          expected: { base_url: expectBase, model: expectModel },
          configMatchesExpected: configMatchesExpected,
          hasApiKey: hasApiKey,
          hasNative: !!(status && status.hasNative),
          keytarError: (status && status.keytarError) || '',
          savedConfigVersion: settings && settings.updated_at ? settings.updated_at : null
        };
      },
      execute: async function () {
        // 单次调用；不重试、不切换模型/供应商
        const req = {
          messages: [{ role: 'user', content: '请只回复四个字：连接成功' }],
          max_tokens: 512,
          temperature: 0.7,
          withMetadata: true
        };
        const res = await handlers.get('llm:generate')(null, req);
        return summarizeDetailedResult(res);
      }
    });

    process.stdout.write(JSON.stringify({
      outcome: envelope.outcome,
      ok: envelope.ok,
      resultFile: resultFile,
      identityCode: envelope.request && envelope.request.result && envelope.request.result.identity
        ? envelope.request.result.identity.code
        : null
    }) + '\n');
  } catch (err) {
    const eo = sanitize(errorToObject(err));
    try {
      writeResultAtomic(resultFile, {
        schemaVersion: 1,
        startedAt: null,
        finishedAt: new Date().toISOString(),
        outcome: 'fatal',
        ok: false,
        preflight: null,
        request: null,
        exception: eo
      });
    } catch (_e) {}
    process.stdout.write(JSON.stringify({
      outcome: 'fatal',
      ok: false,
      error: scrubString(eo.message)
    }) + '\n');
  } finally {
    try { if (ro) ro.close(); } catch (_e) {}
    try { if (store && store.db) store.db.close(); } catch (_e) {}
    cleanupTempDir(workDir);
    // 明确不以退出码判断请求成败；调用方读取结果文件
    process.exitCode = 0;
  }
}

if (require.main === module) {
  main();
}

module.exports = { parseArgs, summarizeDetailedResult };
