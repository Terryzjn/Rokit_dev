'use strict';

// LLM 结果捕获机制测试：原子写入、分层 envelope、异常捕获、脱敏、临时目录清理、
// 以及「调用方读取结果文件而非依赖进程退出码」。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const capture = require('../scripts/llm-result-capture.cjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-capture-'));
}

describe('llm-result-capture · 分层捕获', () => {
  let dir;
  let resultFile;

  beforeEach(() => {
    dir = makeTempDir();
    resultFile = path.join(dir, 'nested', 'result.json');
  });

  afterEach(() => {
    capture.cleanupTempDir(dir);
  });

  it('成功：区分 preflight 与 request 结果，原子写入后可读且无临时文件残留', async () => {
    const env = await capture.runWithResultCapture({
      filePath: resultFile,
      preflight: async () => ({ ok: true, provider: 'custom', base_url: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' }),
      execute: async () => ({ ok: true, http: { status: 200 }, identity: { code: 'A' }, response: { model: 'MiniMax-M3.1-Flash', content: '连接成功' } })
    });

    expect(env.outcome).toBe('success');
    expect(env.ok).toBe(true);
    expect(env.preflight.ok).toBe(true);
    expect(env.request.attempted).toBe(true);
    expect(env.request.completed).toBe(true);
    expect(env.request.result.ok).toBe(true);
    expect(env.exception).toBeNull();
    expect(typeof env.startedAt).toBe('string');
    expect(typeof env.finishedAt).toBe('string');

    const readBack = capture.readResultFile(resultFile);
    expect(readBack.outcome).toBe('success');
    expect(readBack.request.result.response.content).toBe('连接成功');
    const files = fs.readdirSync(path.dirname(resultFile));
    expect(files).toEqual(['result.json']);
  });

  it('预检失败：记录 preflight，不执行请求', async () => {
    const execute = vi.fn();
    const env = await capture.runWithResultCapture({
      filePath: resultFile,
      preflight: async () => ({ ok: false, configMatchesExpected: false, model: 'Wrong' }),
      execute: execute
    });
    expect(env.outcome).toBe('preflight_failed');
    expect(env.ok).toBe(false);
    expect(env.request).toBeNull();
    expect(execute).not.toHaveBeenCalled();
    expect(capture.readResultFile(resultFile).preflight.model).toBe('Wrong');
  });

  it('execute 抛异常：写入 exception 与 request.error，可区分于请求失败结果', async () => {
    const env = await capture.runWithResultCapture({
      filePath: resultFile,
      preflight: async () => ({ ok: true }),
      execute: async () => { throw new Error('boom'); }
    });
    expect(env.outcome).toBe('exception');
    expect(env.ok).toBe(false);
    expect(env.request.attempted).toBe(true);
    expect(env.request.completed).toBe(true);
    expect(env.request.result).toBeNull();
    expect(env.request.error.message).toBe('boom');
    expect(env.exception.message).toBe('boom');
  });

  it('详细结果 ok=false：outcome=request_failed，exception 为空', async () => {
    const env = await capture.runWithResultCapture({
      filePath: resultFile,
      preflight: async () => ({ ok: true }),
      execute: async () => ({ ok: false, error: { type: 'auth_error', message: '鉴权失败' }, identity: { code: 'D' } })
    });
    expect(env.outcome).toBe('request_failed');
    expect(env.ok).toBe(false);
    expect(env.exception).toBeNull();
    expect(env.request.result.identity.code).toBe('D');
  });

  it('重复写入覆盖为完整合法 JSON', () => {
    capture.writeResultAtomic(resultFile, { round: 1, ok: true });
    capture.writeResultAtomic(resultFile, { round: 2, ok: false, note: 'second' });
    const data = capture.readResultFile(resultFile);
    expect(data.round).toBe(2);
    expect(data.note).toBe('second');
    expect(fs.readdirSync(path.dirname(resultFile))).toEqual(['result.json']);
  });
});

describe('llm-result-capture · 脱敏', () => {
  let dir;
  let resultFile;

  beforeEach(() => {
    dir = makeTempDir();
    resultFile = path.join(dir, 'result.json');
  });

  afterEach(() => {
    capture.cleanupTempDir(dir);
  });

  it('移除 Authorization / api_key 等敏感键并清洗 Bearer 明文', async () => {
    const env = await capture.runWithResultCapture({
      filePath: resultFile,
      preflight: async () => ({
        ok: true,
        headers: { Authorization: 'Bearer super-secret-token', 'Content-Type': 'application/json' },
        api_key: 'secret-key-value'
      }),
      execute: async () => ({
        ok: true,
        note: 'Authorization: Bearer abc.def.ghi and api_key=plain-key',
        nested: {
          authorization: 'Bearer nested-token',
          content: '正常回答',
          list: ['Bearer list-token', { x_api_key: 'xsecret' }]
        }
      })
    });

    const raw = fs.readFileSync(resultFile, 'utf8');
    expect(raw).not.toContain('super-secret-token');
    expect(raw).not.toContain('secret-key-value');
    expect(raw).not.toContain('abc.def.ghi');
    expect(raw).not.toContain('plain-key');
    expect(raw).not.toContain('nested-token');
    expect(raw).not.toContain('list-token');
    expect(raw).not.toContain('xsecret');
    expect(raw).not.toContain('"authorization"');
    expect(raw).not.toContain('"api_key"');
    expect(raw).not.toContain('"x_api_key"');

    expect(env.preflight.headers['Content-Type']).toBe('application/json');
    expect(env.preflight.headers.Authorization).toBeUndefined();
    expect(env.request.result.nested.content).toBe('正常回答');
    expect(env.request.result.note).toContain('Authorization: [REDACTED]');
    expect(env.request.result.note).toContain('api_key=[REDACTED]');
    expect(env.request.result.nested.list[0]).toBe('Bearer [REDACTED]');
  });

  it('异常对象中的敏感信息也会被清洗', async () => {
    await capture.runWithResultCapture({
      filePath: resultFile,
      preflight: async () => ({ ok: true }),
      execute: async () => {
        const e = new Error('failed with Authorization: Bearer secret-xyz');
        e.api_key = 'should-not-appear';
        throw e;
      }
    });
    const raw = fs.readFileSync(resultFile, 'utf8');
    expect(raw).not.toContain('secret-xyz');
    expect(raw).not.toContain('should-not-appear');
    expect(capture.readResultFile(resultFile).exception.message).toContain('Authorization: [REDACTED]');
  });
});

describe('llm-result-capture · 退出码独立性与清理', () => {
  let dir;

  beforeEach(() => { dir = makeTempDir(); });
  afterEach(() => { capture.cleanupTempDir(dir); });

  it('子进程退出码非 0 时，调用方仍能从结果文件取得完整成功结果', () => {
    const resultFile = path.join(dir, 'result.json');
    const script = [
      "const c = require(" + JSON.stringify(path.resolve(__dirname, '..', 'scripts', 'llm-result-capture.cjs')) + ");",
      "(async () => {",
      "  await c.runWithResultCapture({",
      "    filePath: " + JSON.stringify(resultFile) + ",",
      "    preflight: async () => ({ ok: true }),",
      "    execute: async () => ({ ok: true, identity: { code: 'A' }, response: { content: '连接成功' } })",
      "  });",
      "  process.exit(1);",
      "})();"
    ].join('\n');
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    expect(child.status).toBe(1);
    const data = capture.readResultFile(resultFile);
    expect(data.outcome).toBe('success');
    expect(data.ok).toBe(true);
    expect(data.exception).toBeNull();
    expect(data.request.result.response.content).toBe('连接成功');
  });

  it('cleanupTempDir 清理隔离临时目录', () => {
    const temp = path.join(dir, 'work');
    fs.mkdirSync(temp, { recursive: true });
    fs.writeFileSync(path.join(temp, 'db.bak'), 'x');
    capture.cleanupTempDir(temp);
    expect(fs.existsSync(temp)).toBe(false);
  });
});
