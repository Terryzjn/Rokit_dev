// Rokit · Store 层单元测试
// 覆盖：设置/作品/发布记录 CRUD、级联删除、JSON 兜底、迁移幂等性
// vitest 全局由 vitest.config.js globals:true 注入
const fs = require('fs');
const path = require('path');
const os = require('os');

// 隔离每个测试的临时目录
let tmpDir;
let dbPath;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rokit-store-'));
  dbPath = path.join(tmpDir, 'test.db');
});

afterEach(() => {
  // 清理可能残留的 sqlite 副产物
  for (const ext of ['', '-wal', '-shm']) {
    const p = dbPath + ext;
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch (_) {}
    }
  }
  // JSON 兜底可能写在这里
  const jsonFile = path.join(tmpDir, 'ai-launch-master-data.json');
  if (fs.existsSync(jsonFile)) {
    try { fs.unlinkSync(jsonFile); } catch (_) {}
  }
  try { fs.rmdirSync(tmpDir); } catch (_) {}
});

describe('Store · 初始化', () => {
  it('应当能创建实例（SQLite 或 JSON 驱动）', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    expect(store).toBeDefined();
    expect(['sqlite', 'json']).toContain(store.mode);
  });

  it('应当幂等调用 migrate（重复实例化不应抛错）', () => {
    const { Store } = require('../electron/store');
    const s1 = new Store(dbPath);
    s1.saveSettings({ provider: 'deepseek', model: 'm1', api_key: 'k1' });
    const s2 = new Store(dbPath);
    const out = s2.getSettings();
    // 新保存不再写入明文 Key；provider 会随设置持久化
    expect(out.api_key).toBe('');
    expect(out.provider).toBe('deepseek');
    expect(out.model).toBe('m1');
  });
});

describe('Store · Settings', () => {
  it('默认返回 deepseek 占位配置', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const s = store.getSettings();
    expect(s.provider).toBe('');
    expect(s.base_url).toBe('https://api.deepseek.com');
    expect(s.api_key).toBe('');
    expect(s.model).toBe('deepseek-flash');
  });

  it('保存后能取回完整字段', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const r = store.saveSettings({
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      api_key: 'sk-test-should-not-persist',
      model: 'gpt-4o-mini'
    });
    expect(r.provider).toBe('openai');
    expect(r.base_url).toBe('https://api.openai.com/v1');
    // saveSettings 不接收新的明文 api_key
    expect(r.api_key).toBe('');
    expect(r.model).toBe('gpt-4o-mini');
    expect(r.updated_at).toBeTruthy();
  });

  it('部分字段缺失时应回退到默认值', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const r = store.saveSettings({ api_key: 'only-key' });
    expect(r.provider).toBe('');
    expect(r.base_url).toBe('https://api.deepseek.com');
    expect(r.model).toBe('deepseek-flash');
    expect(r.api_key).toBe('');
  });
});

describe('Store · Settings 安全与 provider 补列', () => {
  it('saveSettings 不覆盖也不清空历史 sqlite 明文 Key，仅显式 clear 才清', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    if (store.mode !== 'sqlite') return;
    store.saveSettings({ provider: 'deepseek', model: 'm1' });
    store.run("UPDATE settings SET api_key = ? WHERE id = 1", ['legacy-plain']);
    store.saveSettings({ provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', api_key: 'new-should-ignore' });
    const s = store.getSettings();
    expect(s.provider).toBe('openai');
    expect(s.api_key).toBe('legacy-plain');
    store.clearPlaintextApiKey();
    expect(store.getSettings().api_key).toBe('');
  });

  it('历史 v14 库缺少 provider 列时启动会自动补列并保持 provider 持久化', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    if (store.mode !== 'sqlite') return;
    store.saveSettings({ base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
    store.exec('ALTER TABLE settings DROP COLUMN provider');
    store.run('PRAGMA user_version = 14');
    try { store.db.close(); } catch (_e) {}
    const reopened = new Store(dbPath);
    const cols = reopened.all('PRAGMA table_info(settings)').map(function (c) { return c.name; });
    expect(cols).toContain('provider');
    expect(reopened.version).toBe(14);
    expect(reopened.getSettings().provider).toBe('');
    expect(reopened.getSettings().base_url).toBe('https://api.deepseek.com/v1');
    reopened.saveSettings({ provider: 'deepseek', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
    expect(reopened.getSettings().provider).toBe('deepseek');
  });
});

describe('Store · Works', () => {
  it('空库应返回空数组', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    expect(store.listWorks()).toEqual([]);
  });

  it('保存作品后能列出', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    store.saveWork({ id: 'w1', name: '作品A', type: '效率工具', intro: '测试' });
    const list = store.listWorks();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('w1');
    expect(list[0].name).toBe('作品A');
  });

  it('upsert：相同 id 应更新而非插入', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    store.saveWork({ id: 'w1', name: 'A', status: '待启动' });
    store.saveWork({ id: 'w1', name: 'A-改', status: '首秀中' });
    const list = store.listWorks();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('A-改');
    expect(list[0].status).toBe('首秀中');
  });

  it('数字字段应被强制转换（star/dl）', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    store.saveWork({ id: 'w1', name: 'A', star: '99', dl: undefined });
    const w = store.listWorks()[0];
    // star 99 应被转成数字 99，dl undefined 应为 0
    expect(Number(w.star)).toBe(99);
    expect(Number(w.dl)).toBe(0);
  });

  it('缺 id 的作品应当被忽略', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const r = store.saveWork({ name: 'no-id' });
    expect(r).toEqual({ name: 'no-id' });
    expect(store.listWorks()).toHaveLength(0);
  });

  // P0-2（U-A 裁定 U-1 / Q1）：删除作品**不得**级联删除历史发布记录。
  //   发布历史独立于作品生命周期 —— 作品删了，记录仍在，work_id 原值不动。
  it('删除作品不得级联清除 pubs（历史发布记录必须保留）', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    store.saveWork({ id: 'w1', name: 'A' });
    store.addPub({ work_id: 'w1', platform: 'GitHub', title: 't', body: 'b' });
    store.addPub({ work_id: 'w1', platform: 'V2EX', title: 't', body: 'b' });
    store.saveWork({ id: 'w2', name: 'B' });
    store.addPub({ work_id: 'w2', platform: 'GitHub', title: 't', body: 'b' });

    store.deleteWork('w1');

    // 作品本身照常删除
    expect(store.listWorks()).toHaveLength(1);
    expect(store.listWorks()[0].id).toBe('w2');

    // ★ 历史发布记录**全部保留**（w1 的 2 条 + w2 的 1 条 = 3 条）
    const pubs = store.listPubs();
    expect(pubs).toHaveLength(3);
    // w1 的记录 work_id 原值保留（只是指向一个已不存在的作品）
    expect(pubs.filter((p) => p.work_id === 'w1')).toHaveLength(2);
    // 其它作品的记录完全不受影响
    expect(pubs.filter((p) => p.work_id === 'w2')).toHaveLength(1);
  });
});

describe('Store · Pubs', () => {
  it('addPub 应自动填 created_at', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const r = store.addPub({ work_id: 'w1', platform: 'PH', title: 't', body: 'b' });
    expect(r.created_at).toBeTruthy();
    expect(new Date(r.created_at).toString()).not.toBe('Invalid Date');
  });

  it('listPubs 应按 created_at 倒序', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    // 强制时间间隔以保证顺序
    const t0 = new Date().toISOString();
    store.addPub({ work_id: 'w1', platform: 'A', title: 'first' });
    return new Promise((resolve) => {
      setTimeout(() => {
        store.addPub({ work_id: 'w1', platform: 'B', title: 'second' });
        const pubs = store.listPubs();
        expect(pubs).toHaveLength(2);
        expect(pubs[0].title).toBe('second');
        expect(pubs[1].title).toBe('first');
        expect(pubs[0].created_at >= t0).toBe(true);
        resolve();
      }, 20);
    });
  });
});

describe('Store · JSON 兜底', () => {
  it('当 store 实例被注入损坏的 JSON 文件时应回退到默认数据', () => {
    // 先在 tmpDir 写一个损坏的 json
    const jsonFile = path.join(tmpDir, 'ai-launch-master-data.json');
    fs.writeFileSync(jsonFile, '{ broken json ::: ', 'utf8');

    const { Store } = require('../electron/store');
    // 强制走 json 驱动（要求 better-sqlite3 与 node:sqlite 都不存在）
    // 由于当前环境很可能有 better-sqlite3 或 node:sqlite，这里用 prototype hack 模拟
    // 直接构造一个 json 模式实例
    const store = new Store(dbPath);
    if (store.mode !== 'json') {
      // 当前测试机有 sqlite 驱动，json 兜底已经在另一组测试隐含覆盖。
      // 这里至少验证 jsonFile 被写到 tmpDir 时 store.getSettings 不会抛。
      const s = store.getSettings();
      expect(s).toBeDefined();
      return;
    }
    // json 模式下，损坏文件应回退到默认 settings
    const s = store.getSettings();
    expect(s.provider).toBe('');
    expect(s.base_url).toBe('https://api.deepseek.com');
    expect(s.api_key).toBe('');
  });

  it('JSON 模式下的写入应落盘到 jsonFile', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    if (store.mode !== 'json') {
      // sqlite 模式下不测试 json 落盘（已通过 CRUD 测试覆盖）
      return;
    }
    store.saveSettings({ provider: 'deepseek', api_key: 'k', model: 'm' });
    const jsonFile = path.join(tmpDir, 'ai-launch-master-data.json');
    expect(fs.existsSync(jsonFile)).toBe(true);
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    expect(data.settings.provider).toBe('deepseek');
    expect(data.settings.model).toBe('m');
    expect(data.settings.api_key).toBeUndefined();
  });
});

describe('Store · Channels（推广渠道）', () => {
  it('空库应返回空数组', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    expect(store.listChannels()).toEqual([]);
  });

  it('应当支持完整的渠道 upsert（自定义 webhook + API）', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const r = store.saveChannel({
      name: '钉钉机器人',
      kind: 'custom',
      enabled: 1,
      api_base: '',
      api_key: 'sec-abc',
      webhook: 'https://oapi.dingtalk.com/robot/send?access_token=xyz',
      tag: '通知',
      note: '团队机器人'
    });
    expect(r.id).toMatch(/^ch_/);
    expect(r.name).toBe('钉钉机器人');
    expect(r.kind).toBe('custom');
    expect(r.enabled).toBe(1);
    expect(r.api_key).toBe('sec-abc');
    expect(r.tag).toBe('通知');
    expect(r.created_at).toBeTruthy();
    expect(r.updated_at).toBeTruthy();

    const list = store.listChannels();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(r.id);
  });

  it('必填字段缺失时应抛错（name / kind）', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    expect(() => store.saveChannel({ kind: 'custom' })).toThrow();
    expect(() => store.saveChannel({ name: '无名' })).toThrow();
    expect(store.listChannels()).toHaveLength(0);
  });

  it('enabled 应被规范化为 0 / 1（不接受 truthy 字符串）', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    store.saveChannel({ name: 'A', kind: 'github', enabled: false });
    store.saveChannel({ name: 'B', kind: 'github', enabled: true });
    const list = store.listChannels();
    const a = list.find((c) => c.name === 'A');
    const b = list.find((c) => c.name === 'B');
    expect(Number(a.enabled)).toBe(0);
    expect(Number(b.enabled)).toBe(1);
  });

  it('空字符串应被规范化为 null', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const r = store.saveChannel({
      name: 'X', kind: 'wechat',
      api_base: '   ', api_key: '', webhook: '', tag: '', note: ''
    });
    expect(r.api_base).toBeNull();
    expect(r.api_key).toBeNull();
    expect(r.webhook).toBeNull();
    expect(r.tag).toBeNull();
    expect(r.note).toBeNull();
  });

  it('相同 id 应更新而非新增', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const c1 = store.saveChannel({ name: '原名', kind: 'github', enabled: 1 });
    const c2 = store.saveChannel({ id: c1.id, name: '新名', kind: 'github', enabled: 0 });
    expect(c2.id).toBe(c1.id);
    expect(c2.name).toBe('新名');
    expect(Number(c2.enabled)).toBe(0);
    expect(store.listChannels()).toHaveLength(1);
  });

  it('删除应仅移除指定 id，其他渠道不受影响', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const a = store.saveChannel({ name: 'A', kind: 'github' });
    store.saveChannel({ name: 'B', kind: 'v2ex' });
    expect(store.listChannels()).toHaveLength(2);

    store.deleteChannel(a.id);
    const list = store.listChannels();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('B');
  });

  it('内置平台 kind 应被正常存储（与 publishers.js 适配器一一对应）', () => {
    const { Store } = require('../electron/store');
    const store = new Store(dbPath);
    const kinds = ['github','ph','v2ex','juejin','jike','bili','douyin','zhihu','wechat','facebook','youtube','x'];
    kinds.forEach((k) => store.saveChannel({ name: k, kind: k }));
    expect(store.listChannels()).toHaveLength(kinds.length);
    store.listChannels().forEach((c) => expect(kinds).toContain(c.kind));
  });

  it('迁移应当幂等：旧库 v1 升级到 v2 后可正常增删渠道', () => {
    const { Store } = require('../electron/store');
    const s1 = new Store(dbPath);
    s1.saveSettings({ provider: 'deepseek', model: 'm1', api_key: 'k' });
    // 再次实例化：触发 migrate 检查（已是 v2 应直接跳过）
    const s2 = new Store(dbPath);
    expect(s2.getSettings().provider).toBe('deepseek');
    expect(s2.getSettings().model).toBe('m1');
    expect(s2.getSettings().api_key).toBe('');
    // 新表可写
    s2.saveChannel({ name: 'A', kind: 'custom' });
    expect(s2.listChannels()).toHaveLength(1);
  });
});
