// Rokit · Store 层 JSON 兜底模式单元测试
// 覆盖：settings/works/pubs/channels 在 JSON 驱动下的 CRUD、级联删除、损坏文件回退
// vitest 全局由 vitest.config.js globals:true 注入
// 当前测试环境默认有 node:sqlite，本文件通过 Module._load 钩子让 store.js 走 JSON 兜底
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// 用 Module._load 钩子让 better-sqlite3 / node:sqlite "加载失败"，
// 强制 store.js 顶层 try/catch 进入 JSON 兜底分支。
// vitest 在 worker 线程跑测试，这里覆盖 Module._load 即可拦截该线程内的 require。
function installSqliteBlock() {
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'better-sqlite3' || request === 'node:sqlite') {
      const e = new Error("Cannot find module '" + request + "'");
      e.code = 'MODULE_NOT_FOUND';
      throw e;
    }
    return orig.call(this, request, parent, isMain);
  };
  return function restore() { Module._load = orig; };
}

// 拿到清缓存后的 store 模块（避免被 sqlite 模式污染）
function loadStoreAsJson() {
  const id = require.resolve('../electron/store');
  delete require.cache[id];
  return require('../electron/store');
}

let tmpDir;
let dbPath;
let jsonFile;
let restoreSqlite;
let Store;

beforeEach(() => {
  restoreSqlite = installSqliteBlock();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-store-json-'));
  dbPath = path.join(tmpDir, 'test.db');
  jsonFile = path.join(tmpDir, 'ai-launch-master-data.json');
  ({ Store } = loadStoreAsJson());
});

afterEach(() => {
  restoreSqlite();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  // 还原 store 缓存，让下一个测试前是干净状态
  const id = require.resolve('../electron/store');
  delete require.cache[id];
});

describe('Store JSON 兜底 · 初始化', () => {
  it('应当走 json 模式（sqlite 不可用时）', () => {
    const s = new Store(dbPath);
    expect(s.mode).toBe('json');
    expect(s.driver == null).toBe(true);
  });

  it('应将 jsonFile 指向 dbPath 同目录下的 ai-launch-master-data.json', () => {
    const s = new Store(dbPath);
    expect(s.jsonFile).toBe(path.join(path.dirname(dbPath), 'ai-launch-master-data.json'));
    expect(path.dirname(s.jsonFile)).toBe(tmpDir);
  });

  it('初次构造不应抛错（即使 jsonFile 不存在）', () => {
    expect(() => new Store(dbPath)).not.toThrow();
  });

  it('损坏的 JSON 文件应被静默回退到默认数据', () => {
    fs.writeFileSync(jsonFile, '{ broken json ::: ', 'utf8');
    const s = new Store(dbPath);
    expect(s.data.settings).toBeNull();
    expect(s.data.works).toEqual([]);
    expect(s.data.pubs).toEqual([]);
    expect(s.data.channels).toEqual([]);
  });
});

describe('Store JSON 兜底 · Settings', () => {
  it('默认应返回 deepseek 占位配置', () => {
    const s = new Store(dbPath);
    const out = s.getSettings();
    expect(out.provider).toBe('');
    expect(out.base_url).toBe('https://api.deepseek.com');
    expect(out.api_key).toBe('');
    expect(out.model).toBe('deepseek-flash');
  });

  it('saveSettings 后应落盘到 jsonFile（不落新明文 api_key）', () => {
    const s = new Store(dbPath);
    s.saveSettings({ provider: 'deepseek', api_key: 'k1', model: 'm1', base_url: 'https://x.com/v1' });
    expect(fs.existsSync(jsonFile)).toBe(true);
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(data.settings.provider).toBe('deepseek');
    expect(data.settings.api_key).toBeUndefined();
    expect(data.settings.model).toBe('m1');
    expect(data.settings.base_url).toBe('https://x.com/v1');
    expect(s.getSettings().api_key).toBe('');
  });

  it('部分字段缺失时应回退到默认值并写盘', () => {
    const s = new Store(dbPath);
    s.saveSettings({ api_key: 'only-key' });
    expect(s.getSettings().api_key).toBe('');
    expect(s.getSettings().provider).toBe('');
    expect(s.getSettings().base_url).toBe('https://api.deepseek.com');
    expect(s.getSettings().model).toBe('deepseek-flash');
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(data.settings.api_key).toBeUndefined();
  });

  it('JSON 兜底：历史遗留 api_key 保留但不会被新值覆盖', () => {
    fs.writeFileSync(jsonFile, JSON.stringify({
      settings: { base_url: 'https://x.com/v1', api_key: 'legacy-plain', model: 'old' },
      works: [], pubs: [], channels: []
    }), 'utf8');
    const s = new Store(dbPath);
    s.saveSettings({ provider: 'custom', api_key: 'new-plain', model: 'new', base_url: 'https://y.com/v1' });
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(data.settings.api_key).toBe('legacy-plain');
    expect(data.settings.provider).toBe('custom');
    expect(data.settings.model).toBe('new');
    expect(s.getSettings().api_key).toBe('legacy-plain');
    s.clearPlaintextApiKey();
    expect(s.getSettings().api_key).toBe('');
  });

  it('连续多次 saveSettings 应保持单条记录（upsert 语义）', () => {
    const s = new Store(dbPath);
    s.saveSettings({ provider: 'deepseek', model: 'm1' });
    s.saveSettings({ provider: 'openai', model: 'm2' });
    expect(s.getSettings().provider).toBe('openai');
    expect(s.getSettings().model).toBe('m2');
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    // 只应有 1 条 settings
    expect(data.settings.provider).toBe('openai');
    expect(data.settings.model).toBe('m2');
  });

  it('updated_at 字段应在每次保存时被刷新', () => {
    const s = new Store(dbPath);
    s.saveSettings({ model: 'a' });
    const t1 = s.getSettings().updated_at;
    expect(t1).toBeTruthy();
    // 等 10ms 保证 ISO 时间戳差
    return new Promise((resolve) => {
      setTimeout(() => {
        s.saveSettings({ model: 'b' });
        const t2 = s.getSettings().updated_at;
        expect(t2 > t1).toBe(true);
        resolve();
      }, 15);
    });
  });
});

describe('Store JSON 兜底 · Works', () => {
  it('空库应返回空数组', () => {
    const s = new Store(dbPath);
    expect(s.listWorks()).toEqual([]);
  });

  it('saveWork + listWorks 应正常', () => {
    const s = new Store(dbPath);
    s.saveWork({ id: 'w1', name: '作品A', type: '效率工具' });
    const list = s.listWorks();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('作品A');
    expect(list[0].type).toBe('效率工具');
  });

  it('upsert：相同 id 应更新而非新增', () => {
    const s = new Store(dbPath);
    s.saveWork({ id: 'w1', name: 'A', status: '待启动' });
    s.saveWork({ id: 'w1', name: 'A-改', status: '首秀中' });
    expect(s.listWorks()).toHaveLength(1);
    expect(s.listWorks()[0].name).toBe('A-改');
  });

  it('缺 id 的作品应被静默忽略（不抛错，不入库）', () => {
    const s = new Store(dbPath);
    const r = s.saveWork({ name: 'no-id' });
    // saveWork 在缺 id 时直接 return 原对象，不会写盘也不会修改 in-memory
    expect(r.name).toBe('no-id');
    expect(s.listWorks()).toHaveLength(0);
    // 不应触发 saveJson()：jsonFile 仍不存在
    expect(fs.existsSync(jsonFile)).toBe(false);
  });

  it('数字字段（star/dl）应被强制转换', () => {
    const s = new Store(dbPath);
    s.saveWork({ id: 'w1', name: 'A', star: '99', dl: undefined });
    const w = s.listWorks()[0];
    expect(Number(w.star)).toBe(99);
    expect(Number(w.dl)).toBe(0);
  });
});

describe('Store JSON 兜底 · Pubs + 级联删除', () => {
  it('addPub 应自动填 created_at', () => {
    const s = new Store(dbPath);
    const r = s.addPub({ work_id: 'w1', platform: 'GitHub', title: 't', body: 'b' });
    expect(r.created_at).toBeTruthy();
    expect(new Date(r.created_at).toString()).not.toBe('Invalid Date');
  });

  it('listPubs 应包含所有添加的记录', () => {
    const s = new Store(dbPath);
    s.addPub({ work_id: 'w1', platform: 'A', title: 'first' });
    s.addPub({ work_id: 'w1', platform: 'B', title: 'second' });
    const pubs = s.listPubs();
    expect(pubs).toHaveLength(2);
    const titles = pubs.map((p) => p.title);
    expect(titles).toContain('first');
    expect(titles).toContain('second');
  });

  // P0-2（U-A 裁定 U-1 / Q1）：删除作品**不得**级联删除历史发布记录。
  //   发布历史独立于作品生命周期 —— 作品删了，记录仍在，work_id 原值不动。
  it('deleteWork 不得级联清除 pubs（JSON 模式）—— 历史发布记录必须保留', () => {
    const s = new Store(dbPath);
    s.saveWork({ id: 'w1', name: 'A' });
    s.addPub({ work_id: 'w1', platform: 'GitHub', title: 't1' });
    s.addPub({ work_id: 'w1', platform: 'V2EX', title: 't2' });
    s.saveWork({ id: 'w2', name: 'B' });
    s.addPub({ work_id: 'w2', platform: 'GitHub', title: 't3' });

    s.deleteWork('w1');

    // 作品本身照常删除
    expect(s.listWorks()).toHaveLength(1);
    expect(s.listWorks()[0].id).toBe('w2');

    // ★ 历史发布记录**全部保留**（w1 的 2 条 + w2 的 1 条 = 3 条）
    const pubs = s.listPubs();
    expect(pubs).toHaveLength(3);
    const titles = pubs.map((p) => p.title).sort();
    expect(titles).toContain('t1');
    expect(titles).toContain('t2');
    expect(titles).toContain('t3');
    // w1 的记录 work_id 原值保留（只是指向一个已不存在的作品）
    const w1pubs = pubs.filter((p) => p.work_id === 'w1');
    expect(w1pubs).toHaveLength(2);
    // 其它作品的记录完全不受影响
    expect(pubs.filter((p) => p.work_id === 'w2')).toHaveLength(1);

    // 持久化到 jsonFile 后同样体现「记录保留」
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(data.works).toHaveLength(1);
    expect(data.pubs).toHaveLength(3);
  });
});

describe('Store JSON 兜底 · Channels', () => {
  it('空库应返回空数组', () => {
    const s = new Store(dbPath);
    expect(s.listChannels()).toEqual([]);
  });

  it('saveChannel / listChannels 应正常', () => {
    const s = new Store(dbPath);
    const r = s.saveChannel({ name: '钉钉机器人', kind: 'custom', enabled: 1 });
    expect(r.id).toMatch(/^ch_/);
    expect(s.listChannels()).toHaveLength(1);
    // 持久化
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(data.channels).toHaveLength(1);
    expect(data.channels[0].name).toBe('钉钉机器人');
  });

  it('upsert：相同 id 应替换而非新增', () => {
    const s = new Store(dbPath);
    const c1 = s.saveChannel({ name: '原名', kind: 'github' });
    s.saveChannel({ id: c1.id, name: '新名', kind: 'github' });
    const list = s.listChannels();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('新名');
  });

  it('必填字段缺失时应抛错', () => {
    const s = new Store(dbPath);
    expect(() => s.saveChannel({})).toThrow();
    expect(() => s.saveChannel({ name: 'x' })).toThrow();
    expect(() => s.saveChannel({ kind: 'custom' })).toThrow();
  });

  it('enabled 应被规范化为 0 / 1', () => {
    const s = new Store(dbPath);
    s.saveChannel({ name: 'A', kind: 'github', enabled: false });
    s.saveChannel({ name: 'B', kind: 'github', enabled: true });
    const list = s.listChannels();
    expect(Number(list.find((c) => c.name === 'A').enabled)).toBe(0);
    expect(Number(list.find((c) => c.name === 'B').enabled)).toBe(1);
  });

  it('空字符串应被规范化为 null', () => {
    const s = new Store(dbPath);
    const r = s.saveChannel({
      name: 'X', kind: 'wechat',
      api_base: '   ', api_key: '', webhook: '', tag: '', note: ''
    });
    expect(r.api_base).toBeNull();
    expect(r.api_key).toBeNull();
    expect(r.webhook).toBeNull();
    expect(r.tag).toBeNull();
    expect(r.note).toBeNull();
  });

  it('deleteChannel 应仅移除指定 id', () => {
    const s = new Store(dbPath);
    const a = s.saveChannel({ name: 'A', kind: 'github' });
    s.saveChannel({ name: 'B', kind: 'v2ex' });
    s.deleteChannel(a.id);
    expect(s.listChannels()).toHaveLength(1);
    expect(s.listChannels()[0].name).toBe('B');
  });

  it('deleteChannel 传入空 id 应安全 noop', () => {
    const s = new Store(dbPath);
    expect(() => s.deleteChannel('')).not.toThrow();
    expect(() => s.deleteChannel(null)).not.toThrow();
    expect(() => s.deleteChannel(undefined)).not.toThrow();
  });

  it('channels 字段在 JSON 中应为数组（不存在时应自动初始化）', () => {
    // 写一个不含 channels 字段的损坏 json
    fs.writeFileSync(jsonFile, JSON.stringify({ settings: null, works: [], pubs: [] }), 'utf8');
    const s = new Store(dbPath);
    expect(Array.isArray(s.data.channels)).toBe(true);
    s.saveChannel({ name: 'X', kind: 'custom' });
    expect(s.data.channels).toHaveLength(1);
  });
});

describe('Store JSON 兜底 · 持久化往返', () => {
  it('关闭再打开后所有数据应可恢复（模拟进程重启）', () => {
    let s1 = new Store(dbPath);
    s1.saveSettings({ provider: 'deepseek', base_url: 'https://api.deepseek.com/v1', model: 'persist-model', api_key: 'persist-key' });
    s1.saveWork({ id: 'w1', name: '持久化作品' });
    s1.addPub({ work_id: 'w1', platform: 'GitHub', title: 't' });
    s1.saveChannel({ name: '钉钉', kind: 'custom' });

    // 模拟进程重启：丢弃 in-memory 实例，重新构造
    s1 = null;
    const s2 = new Store(dbPath);
    expect(s2.getSettings().provider).toBe('deepseek');
    expect(s2.getSettings().model).toBe('persist-model');
    expect(s2.getSettings().api_key).toBe('');
    expect(s2.listWorks()).toHaveLength(1);
    expect(s2.listWorks()[0].name).toBe('持久化作品');
    expect(s2.listPubs()).toHaveLength(1);
    expect(s2.listChannels()).toHaveLength(1);
    expect(s2.listChannels()[0].name).toBe('钉钉');
  });

  it('JSON 文件体积应保持人可读（pretty-printed）', () => {
    const s = new Store(dbPath);
    s.saveSettings({ provider: 'deepseek', model: 'm' });
    s.saveWork({ id: 'w1', name: 'A' });
    const raw = fs.readFileSync(jsonFile, 'utf8');
    // 含换行和缩进（pretty-printed）
    expect(raw).toMatch(/\n\s{2}"settings"/);
  });
});

// ===========================================================================
// S3-R4 · JSON 原子落盘故障注入测试（J-1 ～ J-6）
//   规格来源：REVISION-GPT-RULINGS-005 §8.3.7。
//   ★ 故障注入方式：在**测试内**替换 fs 模块对象的相关方法（store.js 顶层
//     `const fs = require('fs')` 捕获的是**同一个模块对象引用**，
//     因此对 fs.writeSync / fs.renameSync 等的替换会被 store.js 立即看到）。
//   ★ 绝不依赖真实磁盘满 / 真实权限拒绝。
//   ★ 本组验证的是**注入故障下的失败语义与磁盘未变保证**，
//     **不覆盖** rename 原子性 / 断电持久性 / 强杀恢复。
// ===========================================================================

describe('Store JSON 兜底 · S3-R4 原子落盘故障注入（J-1 ～ J-6）', () => {

  // 在真实 fs 方法之上做一次性替换，测试结束必还原。
  //   ★ patch 函数内部需要调用**原始** fs 方法时，通过 this.orig 取回，避免自递归。
  function withFsPatch(patch, fn) {
    const saved = {};
    Object.keys(patch).forEach((k) => {
      saved[k] = fs[k];
      const orig = fs[k];
      fs[k] = function () {
        const args = Array.prototype.slice.call(arguments);
        return patch[k].apply({ orig: orig, fs: fs }, args);
      };
    });
    try {
      return fn();
    } finally {
      Object.keys(saved).forEach((k) => { fs[k] = saved[k]; });
    }
  }

  // 列出目录下的临时/备份残留文件（.tmp-* / .bak-*）
  function listResidue(dir) {
    return fs.readdirSync(dir).filter(n => /\.tmp-|\.bak-/.test(n)).sort();
  }

  // 构造一个 JSON 模式 store + 一个合法草稿归属 + 一个合法阶段
  function seedStage(s) {
    return {
      id: 'ps_j1',
      title: 'J 组阶段',
      desc: 'd',
      scheduledAt: '2030-01-01T00:00:00.000Z',
      autoPublish: false,
      platforms: ['github'],
      copy: {}
    };
  }

  // J-1 · 临时文件写入失败（F-5 / F-6）=> 目标文件逐字节未变
  it('J-1 临时文件写入失败 => 目标文件未改动，错误码 PLAN_PERSIST_FAILED，临时文件已清理', () => {
    const s = new Store(dbPath);
    const owner = 'draft_j1';
    // 先成功落一次盘，得到一个已知内容的目标文件
    s.savePlanStages(owner, [seedStage(s)]);
    const before = fs.readFileSync(jsonFile);
    expect(before.length).toBeGreaterThan(0);

    let err = null;
    withFsPatch({
      writeSync: function () { const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e; }
    }, function () {
      try {
        s.savePlanStages(owner, [Object.assign({}, seedStage(s), { title: '改写标题' })]);
      } catch (e) { err = e; }
    });

    expect(err).toBeTruthy();
    expect(err.code).toBe('PLAN_PERSIST_FAILED');
    // 目标文件逐字节未变
    const after = fs.readFileSync(jsonFile);
    expect(Buffer.compare(before, after)).toBe(0);
    // 临时文件已清理（无 .tmp-* 残留）
    expect(listResidue(tmpDir).filter(n => /\.tmp-/.test(n))).toEqual([]);
  });

  // J-2 · 临时文件回读校验失败（F-7）=> 目标文件未改动
  it('J-2 临时文件回读校验失败 => 目标文件未改动，错误码 PLAN_PERSIST_FAILED', () => {
    const s = new Store(dbPath);
    const owner = 'draft_j2';
    s.savePlanStages(owner, [seedStage(s)]);
    const before = fs.readFileSync(jsonFile);

    // 注入：写完后让回读拿到「半截内容」=> 字节数不符 => 校验失败
    const origWrite = fs.writeSync;
    let err = null;
    withFsPatch({
      writeSync: function (fd, data) {
        // 只写一半字节到临时文件（其余字节留给回读校验发现不一致）
        const buf = Buffer.from(String(data), 'utf8');
        return origWrite.call(fs, fd, buf.slice(0, Math.max(1, Math.floor(buf.length / 2))), 0, undefined);
      }
    }, function () {
      try {
        s.savePlanStages(owner, [Object.assign({}, seedStage(s), { title: '半截' })]);
      } catch (e) { err = e; }
    });

    expect(err).toBeTruthy();
    expect(err.code).toBe('PLAN_PERSIST_FAILED');
    expect(String(err.message)).toContain('校验失败');
    const after = fs.readFileSync(jsonFile);
    expect(Buffer.compare(before, after)).toBe(0);
    expect(listResidue(tmpDir).filter(n => /\.tmp-/.test(n))).toEqual([]);
  });

  // J-3 · 替换失败且旧件成功改回（F-10）=> 内容逐字节一致，错误码 PLAN_PERSIST_FAILED
  it('J-3 替换失败且旧件成功改回 => 目标文件内容逐字节未变，错误码 PLAN_PERSIST_FAILED（非 DISK_UNCERTAIN）', () => {
    const s = new Store(dbPath);
    const owner = 'draft_j3';
    s.savePlanStages(owner, [seedStage(s)]);
    const before = fs.readFileSync(jsonFile);

    let err = null;
    withFsPatch({
      renameSync: function (a, b) {
        const src = String(a);
        const dst = String(b);
        // 只让步骤 4 的第一次「临时文件 -> 目标」失败
        // （回滚用的「备份 -> 目标」必须放行，否则旧件无法改回）
        if (dst === jsonFile && /\.tmp-/.test(src)) {
          const e = new Error('EPERM: operation not permitted, rename'); e.code = 'EPERM'; throw e;
        }
        return this.orig.call(fs, a, b);
      }
    }, function () {
      try {
        s.savePlanStages(owner, [Object.assign({}, seedStage(s), { title: '替换失败' })]);
      } catch (e) { err = e; }
    });

    expect(err).toBeTruthy();
    expect(err.code).toBe('PLAN_PERSIST_FAILED');
    expect(err.code).not.toBe('PLAN_PERSIST_DISK_UNCERTAIN');
    const after = fs.readFileSync(jsonFile);
    expect(Buffer.compare(before, after)).toBe(0);
    // 旧件已改回原位 => 无 .bak-* 残留
    expect(listResidue(tmpDir).filter(n => /\.bak-/.test(n))).toEqual([]);
  });

  // J-4 · 替换失败且旧件未能改回（F-11）=> 必须报「磁盘状态无法保证」
  it('J-4 替换失败且旧件未能改回 => 报 PLAN_PERSIST_DISK_UNCERTAIN，错误信息含备份绝对路径，备份仍存在', () => {
    const s = new Store(dbPath);
    const owner = 'draft_j4';
    s.savePlanStages(owner, [seedStage(s)]);

    let err = null;
    withFsPatch({
      renameSync: function (a, b) {
        const src = String(a);
        const dst = String(b);
        // 步骤 4「临时文件 -> 目标」失败
        if (dst === jsonFile && /\.tmp-/.test(src)) {
          const e = new Error('EPERM: rename to target failed'); e.code = 'EPERM'; throw e;
        }
        // 步骤 4 的回滚「备份 -> 目标」也失败 => 旧件无法改回
        if (dst === jsonFile && /\.bak-/.test(src)) {
          const e = new Error('EPERM: restore backup failed'); e.code = 'EPERM'; throw e;
        }
        // 其余（步骤 3 备份：目标 -> .bak-*）放行 —— 必须调用**原始**方法，避免自递归
        return this.orig.call(fs, a, b);
      }
    }, function () {
      try {
        s.savePlanStages(owner, [Object.assign({}, seedStage(s), { title: '无法恢复' })]);
      } catch (e) { err = e; }
    });

    expect(err).toBeTruthy();
    expect(err.code).toBe('PLAN_PERSIST_DISK_UNCERTAIN');
    // 错误信息包含备份文件的**绝对路径**
    expect(typeof err.backupPath).toBe('string');
    expect(path.isAbsolute(err.backupPath)).toBe(true);
    expect(String(err.message)).toContain(err.backupPath);
    // ★ 备份文件**仍存在**（不得删除唯一可恢复副本）
    expect(fs.existsSync(err.backupPath)).toBe(true);
  });

  // J-5 · 成功路径：落盘后目标文件可解析且等于新内容，无 .tmp-* 残留
  it('J-5 成功路径 => 目标文件可解析、内容等于新提交、无 .tmp-* / .bak-* 残留', () => {
    const s = new Store(dbPath);
    const owner = 'draft_j5';
    const res = s.savePlanStages(owner, [seedStage(s)]);
    expect(res.ok).toBe(true);

    const raw = fs.readFileSync(jsonFile, 'utf8');
    const parsed = JSON.parse(raw);
    expect(Array.isArray(parsed.plan_stages)).toBe(true);
    const row = parsed.plan_stages.filter(x => x && String(x.work_id) === owner)[0];
    expect(row).toBeTruthy();
    expect(String(row.title)).toBe('J 组阶段');
    // JSON 兜底模式下 copy 以**对象**形态落盘（store.js:2151 `copy: s.copy || {}`）
    expect(row.copy).toEqual({});
    // 读回接口（_planStageOut -> _planParseJson）也必须给出同一结果
    expect(s.listPlanStages(owner)[0].copy).toEqual({});
    // 无残留
    expect(listResidue(tmpDir)).toEqual([]);
  });

  // J-6 · JSON 兜底模式的整体替换语义未回归
  it('J-6 JSON 兜底模式整体替换语义未回归 => 阶段增/改/删与任务同步', () => {
    const s = new Store(dbPath);
    const owner = 'draft_j6';
    // 初次提交：两个阶段
    s.savePlanStages(owner, [
      Object.assign({}, seedStage(s), { id: 'ps_a', title: 'A' }),
      Object.assign({}, seedStage(s), { id: 'ps_b', title: 'B' })
    ]);
    let parsed = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(parsed.plan_stages.filter(x => x && String(x.work_id) === owner)).toHaveLength(2);

    // 改写：ps_a 改标题，ps_b 删除（未出现在入参 => 删除）
    s.savePlanStages(owner, [
      Object.assign({}, seedStage(s), { id: 'ps_a', title: 'A-改写' })
    ]);
    parsed = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    const rows = parsed.plan_stages.filter(x => x && String(x.work_id) === owner);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].title)).toBe('A-改写');

    // 再次构造 store（模拟重启）=> 落库结果一致
    const s2 = new Store(dbPath);
    const out = s2.listPlanStages(owner);
    expect(out).toHaveLength(1);
    expect(String(out[0].title)).toBe('A-改写');
  });

});

// ===========================================================================
// S3-C2 · JSON 模式强杀恢复（JSON 兜底模式 · plan_stages 保存路径）
//   规格来源：本轮实施目标（JSON 模式下保存 plan_stages 时的强杀恢复问题）。
//
//   ★ 测试手法：**真实子进程**在精确的文件操作边界被 SIGKILL，
//     再用**新的 store 实例**（父进程内）执行"重启读取"。
//     子进程脚本见 tests/fixtures/json-kill-helper.js。
//   ★ 专用临时目录：每个用例独立的 os.tmpdir() 子目录；
//     **绝不**访问真实 userData / 生产数据库 / Keytar / OAuth / 用户文件。
//   ★ 本组验证的是**进程级强杀后的恢复语义**，
//     **不覆盖**断电持久性 / rename 原子性 / 硬件故障。
// ===========================================================================

describe('Store JSON 兜底 · S3-C2 强杀恢复（C2-1 ～ C2-6）', () => {

  const HELPER = path.resolve(__dirname, 'fixtures', 'json-kill-helper.js');

  // 在**专用临时目录**里跑子进程脚本，返回 { code, stdout, stderr }。
  //   ★ 子进程只操作传入的临时目录，绝不触碰真实数据目录。
  function runHelper(mode, dir) {
    const res = require('child_process').spawnSync(
      process.execPath, [HELPER, mode, dir],
      { encoding: 'utf8', timeout: 20000 }
    );
    return { code: res.status, stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
  }

  // 列出目录下的临时/备份残留（.tmp-* / .bak-*）
  function residue(dir) {
    return fs.readdirSync(dir).filter(n => /\.tmp-|\.bak-/.test(n)).sort();
  }

  // 读取目录下的正式 JSON 文件
  function readPrimary(dir) {
    const f = path.join(dir, 'ai-launch-master-data.json');
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  }

  // 取某 owner 的阶段标题列表（按存储层读接口）
  function titles(store, owner) {
    return store.listPlanStages(owner).map(s => String(s.title));
  }

  // C2-1 · 强杀发生在"旧文件已改名为备份、临时文件尚未成为正式文件"之后
  //        => 重启后**从备份恢复旧计划**（备份优先于临时文件）。
  it('C2-1 旧文件已备份、新文件未上位时被杀 => 重启从 .bak-* 恢复旧计划', () => {
    const dir = path.join(tmpDir, 'c2-1');
    fs.mkdirSync(dir, { recursive: true });
    const run = runHelper('kill-after-backup', dir);
    // 子进程被 SIGKILL => 非 0 退出码（Windows 上为 1）
    expect(run.code).not.toBe(0);
    // 强杀现场：正式文件**缺失**，备份与临时文件都在
    expect(fs.existsSync(path.join(dir, 'ai-launch-master-data.json'))).toBe(false);
    expect(residue(dir).length).toBeGreaterThan(0);

    // 重启读取（新 store 实例）
    const s2 = new Store(path.join(dir, 'kill.db'));
    expect(s2.mode).toBe('json');
    expect(s2.jsonRecovery.ok).toBe(true);
    expect(s2.jsonRecovery.source).toBe('backup');
    // 恢复的是**旧计划**（备份里的内容），不是临时文件里的新计划
    expect(titles(s2, 'draft_kill')).toEqual(['旧计划']);
    // 恢复成功 => 允许继续写入
    expect(s2.jsonWritable).toBe(true);
    // ★ 保守起见：遗留的备份 / 临时文件**不被自动删除**（保留现场供诊断）
    expect(residue(dir).length).toBeGreaterThan(0);
  });

  // C2-2 · 强杀发生在"新文件已成为正式文件、旧备份尚未清理"之后
  //        => 重启后**保留新计划**，不被旧备份覆盖。
  it('C2-2 新文件已上位、旧备份未清理时被杀 => 重启保留新计划（不被旧备份覆盖）', () => {
    const dir = path.join(tmpDir, 'c2-2');
    fs.mkdirSync(dir, { recursive: true });
    const run = runHelper('kill-after-promote', dir);
    expect(run.code).not.toBe(0);
    // 强杀现场：正式文件已是**新内容**，旧备份仍在
    expect(readPrimary(dir)).toBeTruthy();
    expect(residue(dir).filter(n => /\.bak-/.test(n)).length).toBeGreaterThan(0);

    const s2 = new Store(path.join(dir, 'kill.db'));
    expect(s2.jsonRecovery.ok).toBe(true);
    // ★ 正式文件有效 => **必须**优先使用正式文件（来源 = primary）
    expect(s2.jsonRecovery.source).toBe('primary');
    expect(titles(s2, 'draft_kill')).toEqual(['新计划']);
  });

  // C2-3 · 首次创建计划文件时强杀（临时文件已完整写入，正式文件尚未上位）
  //        => 重启能从**完整临时文件**恢复。
  it('C2-3 首次创建时被杀（仅有完整 .tmp-*）=> 重启从 .tmp-* 恢复计划', () => {
    const dir = path.join(tmpDir, 'c2-3');
    fs.mkdirSync(dir, { recursive: true });
    const run = runHelper('kill-first-create-before-promote', dir);
    expect(run.code).not.toBe(0);
    expect(fs.existsSync(path.join(dir, 'ai-launch-master-data.json'))).toBe(false);
    expect(residue(dir).filter(n => /\.tmp-/.test(n)).length).toBe(1);

    const s2 = new Store(path.join(dir, 'kill.db'));
    expect(s2.jsonRecovery.ok).toBe(true);
    expect(s2.jsonRecovery.source).toBe('temp');
    expect(titles(s2, 'draft_kill')).toEqual(['首次计划']);
  });

  // C2-4 · 不完整 / 无效的临时文件**不得**被采用
  //        => 恢复失败：明确报错，保留现场，禁止写入。
  it('C2-4 不完整临时文件不得被采用 => 明确报错、保留现场、禁止写入', () => {
    const dir = path.join(tmpDir, 'c2-4');
    fs.mkdirSync(dir, { recursive: true });
    const run = runHelper('kill-first-create-partial', dir);
    expect(run.code).not.toBe(0);
    // 现场：只有一个半截的 .tmp-*，没有正式文件
    expect(fs.existsSync(path.join(dir, 'ai-launch-master-data.json'))).toBe(false);
    const before = fs.readdirSync(dir).sort();
    expect(before.filter(n => /\.tmp-/.test(n)).length).toBe(1);

    const s2 = new Store(path.join(dir, 'kill.db'));
    // ★ 恢复失败：不得静默返回空结构后继续当空数据
    expect(s2.jsonRecovery.ok).toBe(false);
    expect(String(s2.jsonRecovery.error)).toMatch(/无法恢复/);
    expect(String(s2.initError)).toMatch(/无法恢复/);
    expect(s2.jsonWritable).toBe(false);
    // ★ 不得返回空计划当作"正常"
    expect(titles(s2, 'draft_kill')).toEqual([]);
    // ★ 全部原文件与候选文件**保留**（现场未被覆盖）
    expect(fs.readdirSync(dir).sort()).toEqual(before);
    // ★ 后续写入必须被拒绝（否则空数据会覆盖现场）
    let err = null;
    try { s2.savePlanStages('draft_kill', [{ id: 'ps_x', title: 'X', desc: '', scheduledAt: '2030-01-01T00:00:00.000Z', autoPublish: false, platforms: ['github'], copy: {} }]); }
    catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.code).toBe('JSON_RECOVERY_FAILED');
    // 现场仍未被覆盖
    expect(fs.readdirSync(dir).sort()).toEqual(before);
  });

  // C2-5 · 正式文件损坏但备份有效 => 恢复备份，且**保留损坏文件**以便诊断。
  it('C2-5 正式文件损坏 + 备份有效 => 恢复备份，损坏文件保留', () => {
    const dir = path.join(tmpDir, 'c2-5');
    fs.mkdirSync(dir, { recursive: true });
    const run = runHelper('kill-after-backup', dir);
    expect(run.code).not.toBe(0);
    const primary = path.join(dir, 'ai-launch-master-data.json');
    const bak = residue(dir).filter(n => /\.bak-/.test(n)).map(n => path.join(dir, n))[0];
    expect(bak).toBeTruthy();
    // 制造"正式文件损坏"现场（模拟正式文件被写坏）
    fs.writeFileSync(primary, '{ this is not valid json ');
    const corruptBytes = fs.readFileSync(primary);

    const s2 = new Store(path.join(dir, 'kill.db'));
    expect(s2.jsonRecovery.ok).toBe(true);
    expect(s2.jsonRecovery.source).toBe('backup');
    expect(titles(s2, 'draft_kill')).toEqual(['旧计划']);
    // ★ 损坏的正式文件**逐字节保留**（便于人工诊断）
    expect(fs.existsSync(primary)).toBe(true);
    expect(Buffer.compare(fs.readFileSync(primary), corruptBytes)).toBe(0);
    // 备份同样保留（保守起见不自动清理）
    expect(fs.existsSync(bak)).toBe(true);
  });

  // C2-6 · 恢复逻辑**重复运行安全**
  //        · 已有有效正式文件时再次启动 => 结果不变（不被遗留备份覆盖）。
  //        · 同一份现场反复重启 => 恢复结果一致。
  it('C2-6 恢复重复运行安全 => 有效正式文件下多次启动结果不变', () => {
    const dir = path.join(tmpDir, 'c2-6');
    fs.mkdirSync(dir, { recursive: true });
    const run = runHelper('kill-after-promote', dir);
    expect(run.code).not.toBe(0);

    const s2 = new Store(path.join(dir, 'kill.db'));
    const s3 = new Store(path.join(dir, 'kill.db'));
    const s4 = new Store(path.join(dir, 'kill.db'));
    // 三次重启：来源恒为 primary（旧备份**不得**覆盖有效的新文件）
    expect(s2.jsonRecovery.source).toBe('primary');
    expect(s3.jsonRecovery.source).toBe('primary');
    expect(s4.jsonRecovery.source).toBe('primary');
    expect(titles(s2, 'draft_kill')).toEqual(['新计划']);
    expect(titles(s3, 'draft_kill')).toEqual(['新计划']);
    expect(titles(s4, 'draft_kill')).toEqual(['新计划']);
    // 正式文件内容未被这些启动改动
    expect(String(readPrimary(dir).plan_stages[0].title)).toBe('新计划');
    // 遗留备份仍保留
    expect(residue(dir).filter(n => /\.bak-/.test(n)).length).toBeGreaterThan(0);
  });

  // C2-7 · 恢复过程本身可重复：同一份"只剩备份"的现场，多次重启都恢复同一结果。
  it('C2-7 只有备份的现场反复重启 => 每次都恢复出同一份计划', () => {
    const dir = path.join(tmpDir, 'c2-7');
    fs.mkdirSync(dir, { recursive: true });
    const run = runHelper('kill-after-backup', dir);
    expect(run.code).not.toBe(0);
    const namesBefore = fs.readdirSync(dir).sort();

    const a = new Store(path.join(dir, 'kill.db'));
    const b = new Store(path.join(dir, 'kill.db'));
    expect(a.jsonRecovery.source).toBe('backup');
    expect(b.jsonRecovery.source).toBe('backup');
    expect(titles(a, 'draft_kill')).toEqual(['旧计划']);
    expect(titles(b, 'draft_kill')).toEqual(['旧计划']);
    // ★ 恢复**只读**：现场文件集合不变（可重复恢复）
    expect(fs.readdirSync(dir).sort()).toEqual(namesBefore);
  });

});
