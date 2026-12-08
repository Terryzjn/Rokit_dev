// Rokit · 统一数据路径模块（electron/paths.js）—— 定向测试（批次 0）
//
// 覆盖用户要求的验证点：
//   T1  dev / install / portable 三种模式识别
//   T2  三种模式下数据根均保持为传入的 userDataRoot
//   T3  显式 ROKIT_USER_DATA 的既有优先级不被改变
//   T4  九类目录的相对路径逐字一致
//   T5  getDataPath() 正常拼接
//   T6  '..'、绝对路径、盘符路径等不能逃逸数据根
//   T7  返回的路径映射不能被外部修改
//   T8  模块导入不创建任何目录、不产生文件系统写入
//   T9  模块在 Node 测试环境下可隔离测试，不要求启动 Electron
//   T10 路径解析在 Windows 路径语义下正确
//
// 策略：全部使用**纯内存**参数（假 userData 根字符串），不创建任何目录，
//   不接触真实用户数据目录，不读写生产数据库。

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PATHS_MODULE = path.join(ROOT, 'electron', 'paths.js');

const paths = require(PATHS_MODULE);

// 纯字符串拼接出的假根目录：**永不创建**
const FAKE_ROOT = path.join(os.tmpdir(), 'rokit-paths-test-fake-userdata');

// 既有实现使用的九类目录相对路径（用于逐字比对）
const LEGACY_RELATIVE = Object.freeze({
  videos: ['videos'],
  savedVideos: ['saved-videos'],
  workVideos: ['work-videos'],
  tempFinalVideos: ['temp', 'videos', 'final'],
  tempWorkVideos: ['temp', 'videos', 'work'],
  tempSourceVideos: ['temp', 'videos', 'source'],
  tempRecorderVideos: ['temp', 'videos', 'recorder'],
  voiceProfiles: ['voice-profiles'],
  tempVoices: ['temp', 'voices']
});

// ---------- 假 electron 模块注入（仅本测试进程内生效） ----------
let ELECTRON_ID = null;
try { ELECTRON_ID = require.resolve('electron'); } catch (_e) { ELECTRON_ID = null; }

function installFakeElectron(app) {
  if (!ELECTRON_ID) return null;
  const prev = require.cache[ELECTRON_ID];
  require.cache[ELECTRON_ID] = {
    id: ELECTRON_ID,
    filename: ELECTRON_ID,
    loaded: true,
    exports: { app }
  };
  return prev === undefined ? null : prev;
}

function restoreElectron(prev) {
  if (!ELECTRON_ID) return;
  if (prev) require.cache[ELECTRON_ID] = prev;
  else delete require.cache[ELECTRON_ID];
}

function makeApp(root, isPackaged) {
  return {
    isPackaged: isPackaged === true,
    getPath(name) {
      if (name === 'userData') return root;
      throw new Error('unexpected-getPath:' + name);
    }
  };
}

describe('electron/paths.js · 统一数据路径模块（批次 0）', () => {
  describe('T1 · 运行模式识别', () => {
    it('dev / install 依据 app.isPackaged（项目既有约定）', () => {
      expect(paths.getRuntimeMode({ app: makeApp(FAKE_ROOT, false), env: {} })).toBe('dev');
      expect(paths.getRuntimeMode({ app: makeApp(FAKE_ROOT, true), env: {} })).toBe('install');
    });

    it('portable 依据 PORTABLE_EXECUTABLE_DIR 判定，且优先级高于 dev/install', () => {
      const app = makeApp(FAKE_ROOT, true);
      expect(paths.getRuntimeMode({ app, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\RokitPortable' } })).toBe('portable');
      // 未打包 + 便携环境变量 → 仍判为 portable
      const devApp = makeApp(FAKE_ROOT, false);
      expect(paths.getRuntimeMode({ app: devApp, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\RokitPortable' } })).toBe('portable');
    });

    it('空环境变量不触发 portable', () => {
      const app = makeApp(FAKE_ROOT, true);
      expect(paths.getRuntimeMode({ app, env: { PORTABLE_EXECUTABLE_DIR: '' } })).toBe('install');
    });
  });

  describe('T2 · 三种模式下数据根均为 userDataRoot', () => {
    it('dev / install / portable 下 getDataRoot() === getUserDataRoot() === app.getPath("userData")', () => {
      const cases = [
        ['dev', makeApp(FAKE_ROOT, false), {}],
        ['install', makeApp(FAKE_ROOT, true), {}],
        ['portable', makeApp(FAKE_ROOT, true), { PORTABLE_EXECUTABLE_DIR: 'D:\\RokitPortable' }]
      ];
      for (const [mode, app, env] of cases) {
        expect(paths.getRuntimeMode({ app, env })).toBe(mode);
        expect(paths.getDataRoot(app)).toBe(FAKE_ROOT);
        expect(paths.getUserDataRoot(app)).toBe(FAKE_ROOT);
        expect(paths.getDataRoot(app)).toBe(app.getPath('userData'));
      }
    });

    it('便携模式下数据根仍然是 userDataRoot（本批次不启用便携目录）', () => {
      const app = makeApp(FAKE_ROOT, true);
      const mode = paths.getRuntimeMode({ app, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\RokitPortable' } });
      expect(mode).toBe('portable');
      expect(paths.getDataRoot(app)).not.toBe('D:\\RokitPortable');
      expect(paths.getDataRoot(app)).toBe(FAKE_ROOT);
    });
  });

  describe('T3 · ROKIT_USER_DATA 既有优先级不被改变', () => {
    it('模块不消费 ROKIT_USER_DATA，数据根完全来自 app.getPath("userData")', () => {
      const prev = process.env.ROKIT_USER_DATA;
      process.env.ROKIT_USER_DATA = 'rokit-acc-override';
      try {
        const app = makeApp(FAKE_ROOT, true);
        expect(paths.getDataRoot(app)).toBe(FAKE_ROOT);
        expect(paths.getDataRoot(app)).toBe(app.getPath('userData'));
      } finally {
        if (prev === undefined) delete process.env.ROKIT_USER_DATA;
        else process.env.ROKIT_USER_DATA = prev;
      }
    });

    it('源码（去注释后）不出现 ROKIT_USER_DATA', () => {
      const src = fs.readFileSync(PATHS_MODULE, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code).not.toContain('ROKIT_USER_DATA');
    });
  });

  describe('T4 · 九类目录相对路径逐字一致', () => {
    it('RELATIVE_DIRS 的键集合与既有目录完全一致', () => {
      expect(Object.keys(paths.getRelativeDirs()).sort()).toEqual(Object.keys(LEGACY_RELATIVE).sort());
    });

    it('每一类的相对路径分段与既有字面量逐字相同', () => {
      const rel = paths.getRelativeDirs();
      for (const key of Object.keys(LEGACY_RELATIVE)) {
        expect(Array.from(rel[key])).toEqual(LEGACY_RELATIVE[key]);
        expect(path.join(...rel[key])).toBe(path.join(...LEGACY_RELATIVE[key]));
      }
    });

    it('九类目录的绝对路径与 path.join(userData, 原相对目录) 逐字相同', () => {
      const map = paths.getPaths(makeApp(FAKE_ROOT, true));
      for (const key of Object.keys(LEGACY_RELATIVE)) {
        expect(map[key]).toBe(path.join(FAKE_ROOT, ...LEGACY_RELATIVE[key]));
      }
    });

    it('temp/videos 父根分段与既有实现一致', () => {
      expect(Array.from(paths.RELATIVE_TEMP_VIDEOS)).toEqual(['temp', 'videos']);
    });
  });

  describe('T5 · getDataPath() 正常拼接', () => {
    it('单段、多段、数组段与空段均按数据根拼接', () => {
      const prev = installFakeElectron(makeApp(FAKE_ROOT, true));
      try {
        expect(paths.getDataPath('videos')).toBe(path.join(FAKE_ROOT, 'videos'));
        expect(paths.getDataPath('temp', 'videos', 'final')).toBe(path.join(FAKE_ROOT, 'temp', 'videos', 'final'));
        expect(paths.getDataPath(paths.RELATIVE_DIRS.tempFinalVideos)).toBe(path.join(FAKE_ROOT, 'temp', 'videos', 'final'));
        expect(paths.getDataPath('temp', 'videos', '')).toBe(path.join(FAKE_ROOT, 'temp', 'videos'));
        expect(paths.getDataPathUnder(FAKE_ROOT, 'work-videos')).toBe(path.join(FAKE_ROOT, 'work-videos'));
      } finally {
        restoreElectron(prev);
      }
    });
  });

  describe('T6 · 不能逃逸数据根', () => {
    it('拒绝 .. / 绝对路径 / 盘符路径 / UNC', () => {
      const prev = installFakeElectron(makeApp(FAKE_ROOT, true));
      try {
        expect(() => paths.getDataPath('..')).toThrow();
        expect(() => paths.getDataPath('../evil')).toThrow();
        expect(() => paths.getDataPath('a/../../evil')).toThrow();
        expect(() => paths.getDataPath('..\\evil')).toThrow();
        expect(() => paths.getDataPath(path.join(os.tmpdir(), 'evil'))).toThrow();
        expect(() => paths.getDataPath('C:\\Windows\\System32')).toThrow();
        expect(() => paths.getDataPath('C:/Windows/System32')).toThrow();
        expect(() => paths.getDataPath('\\\\server\\share')).toThrow();
        expect(() => paths.getDataPath('x\0y')).toThrow();
      } finally {
        restoreElectron(prev);
      }
    });

    it('getDataPathUnder 同样拒绝逃逸片段', () => {
      expect(() => paths.getDataPathUnder(FAKE_ROOT, '..', 'evil')).toThrow();
      expect(() => paths.getDataPathUnder(FAKE_ROOT, '..\\evil')).toThrow();
    });
  });

  describe('T7 · 路径映射不可被外部修改', () => {
    it('getPaths() 与 getRelativeDirs() 均被冻结', () => {
      const map = paths.getPaths(makeApp(FAKE_ROOT, true));
      expect(Object.isFrozen(map)).toBe(true);
      expect(Object.isFrozen(paths.getRelativeDirs())).toBe(true);
      try { map.videos = 'HACKED'; } catch (_e) { /* 严格模式抛错 */ }
      expect(map.videos).toBe(path.join(FAKE_ROOT, 'videos'));
    });

    it('RELATIVE_DIRS 的内部数组也被冻结', () => {
      expect(Object.isFrozen(paths.RELATIVE_DIRS.videos)).toBe(true);
      try { paths.RELATIVE_DIRS.videos.push('evil'); } catch (_e) { /* 严格模式抛错 */ }
      expect(Array.from(paths.RELATIVE_DIRS.videos)).toEqual(['videos']);
    });
  });

  describe('T8 · 导入不产生文件系统写入', () => {
    it('在独立子进程中导入模块：零目录创建、零文件写入', () => {
      const script = [
        "const fs = require('fs');",
        "const calls = [];",
        "const names = ['mkdirSync','mkdir','writeFileSync','writeFile','appendFileSync','copyFileSync','renameSync','rmSync','unlinkSync','rmdirSync','symlinkSync'];",
        "for (const n of names) { if (typeof fs[n] !== 'function') continue; fs[n] = function(...a) { calls.push(n + ':' + a[0]); return undefined; }; }",
        'require(' + JSON.stringify(PATHS_MODULE) + ');',
        'process.stdout.write(JSON.stringify(calls));'
      ].join('\n');
      const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
      expect(JSON.parse(String(out).trim())).toEqual([]);
    });
  });

  describe('T9 · 可在纯 Node 环境隔离测试', () => {
    it('不启动 Electron 也能使用显式根的接口', () => {
      expect(paths.getDataPathUnder(FAKE_ROOT, 'videos')).toBe(path.join(FAKE_ROOT, 'videos'));
      expect(paths.getDataPathUnder(FAKE_ROOT, paths.RELATIVE_DIRS.tempVoices)).toBe(path.join(FAKE_ROOT, 'temp', 'voices'));
    });

    it('无 Electron 上下文时不得静默回退到错误的根', () => {
      const prev = installFakeElectron(undefined);
      try {
        expect(() => paths.getDataRoot()).toThrow();
        expect(() => paths.getUserDataRoot()).toThrow();
        // 显式传入无效 app 同样必须抛错（保持既有 fallback 语义）
        expect(() => paths.getDataRoot(undefined)).toThrow();
        expect(() => paths.getUserDataRoot(null)).toThrow();
        // 模式识别在无 Electron 时仍可用
        expect(['dev', 'install', 'portable']).toContain(paths.getRuntimeMode({ env: {} }));
      } finally {
        restoreElectron(prev);
      }
    });
  });

  describe('T10 · Windows 路径语义', () => {
    it('盘符根下的多级拼接与 win32 语义一致', () => {
      const winRoot = 'C:\\Users\\Tester\\AppData\\Roaming\\Rokit';
      expect(path.win32.join(winRoot, 'temp', 'videos', 'final')).toBe('C:\\Users\\Tester\\AppData\\Roaming\\Rokit\\temp\\videos\\final');
      expect(path.win32.relative(winRoot, path.win32.join(winRoot, 'videos'))).toBe('videos');
      expect(path.win32.relative('C:\\root', 'D:\\other')).not.toBe('other');
    });

    if (process.platform === 'win32') {
      it('Windows 上模块对盘符根的解析与 win32 一致', () => {
        const winRoot = 'C:\\Users\\Tester\\AppData\\Roaming\\Rokit';
        expect(paths.getDataPathUnder(winRoot, 'temp', 'videos', 'final')).toBe('C:\\Users\\Tester\\AppData\\Roaming\\Rokit\\temp\\videos\\final');
        expect(paths.getDataPathUnder(winRoot, 'work-videos')).toBe('C:\\Users\\Tester\\AppData\\Roaming\\Rokit\\work-videos');
      });
    }
  });
});
