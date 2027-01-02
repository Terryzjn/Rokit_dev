'use strict';

// LLM 请求结果捕获：
//   - 分层 envelope：preflight（预检）/ request（请求结果）/ exception（异常结果）
//   - 结果文件先写同目录临时文件，fsync 后原子 rename，调用方读取完整文件
//   - 写入前递归脱敏：移除敏感字段、替换 Bearer / api_key 明文
//   - 不依赖进程退出码判断请求是否成功（调用方应以结果文件中的 ok/outcome 为准）

const fs = require('fs');
const path = require('path');

const SENSITIVE_KEY_RE = /^(authorization|proxy-authorization|(x[-_])?api[-_]?key|apikey|password|secret|access_token|refresh_token|id_token)$/i;

function scrubString(input) {
  return String(input == null ? '' : input)
    .replace(/(authorization\s*[:=]\s*)(?:Bearer\s+)?([^\s"',}]+)/gi, '$1[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(api[-_]?key\s*[:=]\s*)([^\s"',}]+)/gi, '$1[REDACTED]');
}

function sanitize(value, ancestors) {
  if (typeof value === 'string') return scrubString(value);
  if (value === null || typeof value !== 'object') return value;
  const stack = ancestors || [];
  if (stack.indexOf(value) !== -1) return '[Circular]';
  stack.push(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map(function (v) { return sanitize(v, stack); });
  } else {
    out = {};
    Object.keys(value).forEach(function (k) {
      if (SENSITIVE_KEY_RE.test(k)) return;
      out[k] = sanitize(value[k], stack);
    });
  }
  stack.pop();
  return out;
}

function writeResultAtomic(filePath, result) {
  if (!filePath) throw new Error('result file path is required');
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const clean = sanitize(result);
  const json = JSON.stringify(clean, null, 2);
  const tmp = path.join(
    dir,
    '.' + path.basename(filePath) + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2)
  );
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, json, 'utf8');
    try { fs.fsyncSync(fd); } catch (_e) {}
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_e) {} }
    try { fs.unlinkSync(tmp); } catch (_e) {}
    throw e;
  }
  return clean;
}

function readResultFile(filePath) {
  if (!filePath) throw new Error('result file path is required');
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function errorToObject(err) {
  if (!err) return { name: 'Error', message: 'unknown error' };
  if (typeof err === 'string') return { name: 'Error', message: err };
  return {
    name: err.name || 'Error',
    message: err.message || String(err),
    code: err.code != null ? err.code : null,
    stack: err.stack || null
  };
}

// 执行分层捕获。preflight 返回 {ok:false} 时停止，不执行 execute。
// execute 的结果原样（脱敏后）写入 request.result；抛出的异常写入 exception，
// 同时 request.completed=true / request.error 记录异常，便于调用方区分。
async function runWithResultCapture(options) {
  options = options || {};
  const filePath = options.filePath;
  if (!filePath) throw new Error('filePath is required');
  const envelope = {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    outcome: 'incomplete',
    ok: false,
    preflight: null,
    request: null,
    exception: null
  };

  try {
    if (typeof options.preflight === 'function') {
      const pf = await options.preflight();
      envelope.preflight = sanitize(pf);
      writeResultAtomic(filePath, envelope);
      if (!pf || pf.ok !== true) {
        envelope.outcome = 'preflight_failed';
        envelope.ok = false;
        envelope.finishedAt = new Date().toISOString();
        writeResultAtomic(filePath, envelope);
        return envelope;
      }
    }

    if (typeof options.execute !== 'function') {
      envelope.outcome = 'no_execute';
      envelope.finishedAt = new Date().toISOString();
      writeResultAtomic(filePath, envelope);
      return envelope;
    }

    envelope.request = { attempted: true, completed: false, result: null, error: null };
    try {
      const result = await options.execute(envelope);
      envelope.request.completed = true;
      envelope.request.result = sanitize(result);
      envelope.ok = !!(result && result.ok === true);
      envelope.outcome = envelope.ok ? 'success' : 'request_failed';
    } catch (err) {
      const eo = sanitize(errorToObject(err));
      envelope.request.completed = true;
      envelope.request.error = eo;
      envelope.exception = eo;
      envelope.ok = false;
      envelope.outcome = 'exception';
    }
  } catch (err) {
    envelope.exception = sanitize(errorToObject(err));
    envelope.ok = false;
    envelope.outcome = envelope.preflight ? 'exception' : 'preflight_exception';
  }

  envelope.finishedAt = new Date().toISOString();
  writeResultAtomic(filePath, envelope);
  return envelope;
}

function cleanupTempDir(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) {}
}

module.exports = {
  SENSITIVE_KEY_RE,
  scrubString,
  sanitize,
  writeResultAtomic,
  readResultFile,
  runWithResultCapture,
  cleanupTempDir
};
