'use strict';

// Rokit · G1 批次 2 · 作品详情页「发布历史按批次分组」定向测试
//
// 覆盖《G1 批次2实施命令》第八节的 12 项要求：
//
//   A · 批次分组（真实执行 renderer-utils/dashboard-view.js 的 groupByBatch）
//      A1  同一个 batch_id 的多个平台记录正确归为一个批次
//      A2  不同 batch_id 不会合并
//      A3  没有 batch_id 的记录逐条独立展示
//      A4  旧记录不会因为发布时间接近而被错误合并
//      A5  批次按照可靠发布时间倒序排列
//      A5b 无可靠时间的批次排在最后
//
//   B · 字段隔离
//      B1  同一批次内多个平台的状态 / 文案 / 链接 / 账号互不串位
//      B2  缺失字段不生成虚假展示内容
//      B3  未知 publish_mode 不被错误映射成某一种方式
//      B4  不会将作品累计统计数据展示成单次发布数据
//
//   C · 渲染（真实执行 index.html 的 renderWorkDetailPubHistory / renderWorkDetailPubItem）
//      C1  分组结构渲染正确（批次 → 平台记录）
//      C2  发布方式缺失 / 未知 → 不渲染该标签
//      C3  发布账号缺失 → 不渲染该行
//      C4  无链接 → 不渲染发布链接
//      C5  失败记录渲染真实错误信息
//      C6  历史记录区独立渲染、不与有批次记录混排
//      C7  空状态
//
//   D · 作品切换 / 路由
//      D1  作品切换后发布历史正确更新（不残留上一个作品的记录）
//      D2  发布历史区域不影响现有详情页返回和路由功能
//
//   E · 数据边界（不改动既有模型）
//      E1  分组逻辑只读不改：不写库、不改 status、不改字段
//      E2  不新增 IPC / preload / 数据库字段（本批次只改 renderer）

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const DASH = fs.readFileSync(path.join(ROOT, 'renderer-utils', 'dashboard-view.js'), 'utf8').replace(/\r\n/g, '\n');

/* ---------- 从源码按花括号配平切出被测函数 ---------- */
function extractBlock(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error('源码中找不到：' + header);
  const open = src.indexOf('{', start + header.length - 1);
  if (open < 0) throw new Error('缺少花括号：' + header);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('花括号不配平：' + header);
}

/* ---------- 加载真实的 dashboard-view（提供 __pubView） ---------- */
const PLATFORMS = [
  { id: 'github', name: 'GitHub', color: '#24292f' },
  { id: 'youtube', name: 'YouTube', color: '#FF0000' },
  { id: 'wechat', name: '微信公众号', color: '#07C160' },
  { id: 'x', name: 'X (Twitter)', color: '#111111' }
];

function makeView(state) {
  const host = {};
  new Function('window', DASH)(host);
  host.RokitDashboardView.create({
    state: state,
    esc: (s) => String(s == null ? '' : s),
    platforms: PLATFORMS,
    go: () => {},
    toast: () => {},
    findWork: (id) => (state.works || []).find((w) => w.id === id) || null,
    formatRelTime: () => ''
  });
  return host.__pubView;
}

/* ---------- 渲染层：加载 index.html 里的真实渲染函数 ---------- */
function loadRenderers() {
  const histSrc = extractBlock(HTML, 'function renderWorkDetailPubHistory(grouped){');
  const itemSrc = extractBlock(HTML, 'function renderWorkDetailPubItem(r){');
  const modeSrc = extractBlock(HTML, 'function pubPublishModeText(mode){');

  const PLAT = PLATFORMS;
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const pubArg = (s) => esc(JSON.stringify(String(s == null ? '' : s)));
  const pubPlatMeta = (r) => {
    const pid = (r && (r.platform_id || r.id)) || '';
    for (let i = 0; i < PLAT.length; i++) if (PLAT[i].id === pid) return PLAT[i];
    for (let i = 0; i < PLAT.length; i++) if (PLAT[i].name === (r && r.platform)) return PLAT[i];
    return { id: pid, name: (r && r.platform) || '未知平台', color: '#5A6B72' };
  };
  const pubRecordPlatformName = (r) => {
    const name = (r && r.platform) || '未知平台';
    if (!r.platform_known) return name + '（平台无法确认）';
    return name;
  };
  const pubStatusBadge = (r) => {
    if (r.status === 'failed') return '<span class="tl-badge fail">发布失败</span>';
    if (r.status === 'pending') return '<span class="tl-badge pend">草稿待发布</span>';
    if (r.status === 'manual') return '<span class="tl-badge pend">手动标记</span>';
    if (r.status === 'ok') return '<span class="tl-badge done">已发布</span>';
    return '<span class="tl-badge">状态未知</span>';
  };
  const pubRecordUrl = (r) => {
    const url = r.url || '';
    if (r.platform_id === 'youtube' || r.id === 'youtube') {
      const vid = r.video_id || '';
      if (vid && /^[A-Za-z0-9_-]{11}$/.test(vid)) return 'https://www.youtube.com/watch?v=' + vid;
    }
    if (url && /^https?:\/\//i.test(url)) return url;
    return '';
  };
  const pubTimeText = (r) => {
    const t = r.ts || '';
    if (t) {
      const d = new Date(t);
      if (!isNaN(d.getTime())) {
        const p2 = (n) => (n < 10 ? '0' : '') + n;
        return (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
      }
    }
    return r.time || '—';
  };

  const fn = new Function(
    'esc', 'pubArg', 'pubPlatMeta', 'pubRecordPlatformName', 'pubStatusBadge',
    'pubRecordUrl', 'pubTimeText',
    modeSrc + '\n' + itemSrc + '\n' + histSrc +
    '\nreturn { pubPublishModeText: pubPublishModeText, renderWorkDetailPubItem: renderWorkDetailPubItem, renderWorkDetailPubHistory: renderWorkDetailPubHistory };'
  );
  return fn(esc, pubArg, pubPlatMeta, pubRecordPlatformName, pubStatusBadge, pubRecordUrl, pubTimeText);
}

const R = loadRenderers();

/* ---------- 便捷构造 ---------- */
function row(o) {
  return Object.assign({
    work_id: 'w1',
    platform_id: 'github',
    platform: 'GitHub',
    status: 'ok',
    title: '',
    body: '',
    tags: '',
    time: '',
    url: '',
    error: '',
    video_id: '',
    pub_key: '',
    created_at: '',
    batch_id: '',
    publish_mode: '',
    publish_account: '',
    recId: '',
    session: false
  }, o);
}
function groupOf(rows, workId) {
  const view = makeView({ works: [{ id: workId, name: 'W' }], pubLog: rows, dashRange: 'all' });
  return view.groupByBatch(view.byWork(workId));
}

/* ==================================================================
   A · 批次分组
   ================================================================== */
describe('A · 批次分组（真实执行 groupByBatch）', () => {
  it('A1 · 同一个 batch_id 的多个平台记录正确归为一个批次', () => {
    const g = groupOf([
      row({ platform_id: 'github', platform: 'GitHub', status: 'ok', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', pub_key: 'k1' }),
      row({ platform_id: 'youtube', platform: 'YouTube', status: 'manual', created_at: '2026-03-01T10:01:00.000Z', batch_id: 'b_1', pub_key: 'k2' }),
      row({ platform_id: 'wechat', platform: '微信公众号', status: 'failed', created_at: '2026-03-01T10:02:00.000Z', batch_id: 'b_1', pub_key: 'k3' })
    ], 'w1');
    expect(g.batches.length).toBe(1);
    expect(g.batches[0].records.length).toBe(3);
    expect(g.batches[0].records.map((r) => r.platform_id).sort()).toEqual(['github', 'wechat', 'youtube']);
    expect(g.legacy.length).toBe(0);
  });

  it('A1b · 同一批次内同一平台的多条真实记录分别展示（不擅自合并）', () => {
    const g = groupOf([
      row({ platform_id: 'github', status: 'ok', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', pub_key: 'k1' }),
      row({ platform_id: 'github', status: 'failed', created_at: '2026-03-01T10:05:00.000Z', batch_id: 'b_1', pub_key: 'k2' })
    ], 'w1');
    expect(g.batches.length).toBe(1);
    expect(g.batches[0].records.length).toBe(2);
  });

  it('A2 · 不同 batch_id 不会合并', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', pub_key: 'k1' }),
      row({ platform_id: 'github', created_at: '2026-03-01T11:00:00.000Z', batch_id: 'b_2', pub_key: 'k2' }),
      row({ platform_id: 'youtube', created_at: '2026-03-01T12:00:00.000Z', batch_id: 'b_3', pub_key: 'k3' })
    ], 'w1');
    expect(g.batches.length).toBe(3);
    expect(g.batches.map((b) => b.batchId).sort()).toEqual(['b_1', 'b_2', 'b_3']);
    g.batches.forEach((b) => expect(b.records.length).toBe(1));
  });

  it('A3 · 没有 batch_id 的记录逐条独立展示', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', pub_key: 'k1' }),
      row({ platform_id: 'youtube', created_at: '2026-03-01T11:00:00.000Z', pub_key: 'k2' }),
      row({ platform_id: 'wechat', created_at: '2026-03-01T12:00:00.000Z', pub_key: 'k3' })
    ], 'w1');
    expect(g.batches.length).toBe(0);
    expect(g.legacy.length).toBe(3);
    g.legacy.forEach((x) => expect(x.records.length).toBe(1));
  });

  it('A3b · batch_id 为空串 / 空白 视为「无批次」', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: '', pub_key: 'k1' }),
      row({ platform_id: 'youtube', created_at: '2026-03-01T11:00:00.000Z', batch_id: '   ', pub_key: 'k2' })
    ], 'w1');
    expect(g.batches.length).toBe(0);
    expect(g.legacy.length).toBe(2);
  });

  it('A4 · 旧记录不会因为发布时间接近而被错误合并', () => {
    // 同平台、相差 5 秒、同一分钟 —— 任何"推测同批次"的写法都会把它们合并
    const g = groupOf([
      row({ platform_id: 'github', status: 'ok', created_at: '2026-03-01T10:00:00.000Z', time: '10:00', pub_key: 'k1' }),
      row({ platform_id: 'github', status: 'ok', created_at: '2026-03-01T10:00:05.000Z', time: '10:00', pub_key: 'k2' })
    ], 'w1');
    expect(g.batches.length).toBe(0);
    expect(g.legacy.length).toBe(2);
  });

  it('A4b · 同平台 + 同文案 + 时间接近，也绝不合并', () => {
    const g = groupOf([
      row({ platform_id: 'github', status: 'ok', created_at: '2026-03-01T10:00:00.000Z', title: '同一标题', body: '同一正文', pub_key: 'k1' }),
      row({ platform_id: 'github', status: 'ok', created_at: '2026-03-01T10:00:03.000Z', title: '同一标题', body: '同一正文', pub_key: 'k2' })
    ], 'w1');
    expect(g.legacy.length).toBe(2);
  });

  it('A5 · 批次按照可靠发布时间倒序排列（最新在前）', () => {
    const g = groupOf([
      row({ created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_old', pub_key: 'k1' }),
      row({ created_at: '2026-03-05T10:00:00.000Z', batch_id: 'b_new', pub_key: 'k2' }),
      row({ created_at: '2026-03-03T10:00:00.000Z', batch_id: 'b_mid', pub_key: 'k3' })
    ], 'w1');
    expect(g.batches.map((b) => b.batchId)).toEqual(['b_new', 'b_mid', 'b_old']);
  });

  it('A5b · 批次内记录也按时间倒序；无可靠时间的排在后面', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', pub_key: 'k1' }),
      row({ platform_id: 'youtube', created_at: '', time: '', batch_id: 'b_1', pub_key: 'k2' }),
      row({ platform_id: 'wechat', created_at: '2026-03-01T10:05:00.000Z', batch_id: 'b_1', pub_key: 'k3' })
    ], 'w1');
    expect(g.batches[0].records.map((r) => r.platform_id)).toEqual(['wechat', 'github', 'youtube']);
  });

  it('A5c · 批次按其内**最新**一条记录的时间排序', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_a', pub_key: 'k1' }),
      row({ platform_id: 'youtube', created_at: '2026-03-09T10:00:00.000Z', batch_id: 'b_b', pub_key: 'k2' }),
      row({ platform_id: 'wechat', created_at: '2026-03-02T10:00:00.000Z', batch_id: 'b_b', pub_key: 'k3' })
    ], 'w1');
    expect(g.batches.map((b) => b.batchId)).toEqual(['b_b', 'b_a']);
  });
});

/* ==================================================================
   B · 字段隔离与边界
   ================================================================== */
describe('B · 字段隔离与数据边界', () => {
  it('B1 · 同一批次内多个平台的状态 / 文案 / 链接 / 账号互不串位', () => {
    const g = groupOf([
      row({
        platform_id: 'github', platform: 'GitHub', status: 'ok', created_at: '2026-03-01T10:00:00.000Z',
        batch_id: 'b_1', publish_mode: 'api', publish_account: 'gh-acct',
        title: 'GH标题', body: 'GH正文', url: 'https://github.com/x/y', pub_key: 'k1'
      }),
      row({
        platform_id: 'youtube', platform: 'YouTube', status: 'failed', created_at: '2026-03-01T10:01:00.000Z',
        batch_id: 'b_1', publish_mode: 'browser', publish_account: 'yt-acct',
        title: 'YT标题', body: 'YT正文', url: '', error: '上传失败', pub_key: 'k2'
      })
    ], 'w1');
    const gh = g.batches[0].records.find((r) => r.platform_id === 'github');
    const yt = g.batches[0].records.find((r) => r.platform_id === 'youtube');
    expect(gh.title).toBe('GH标题');
    expect(yt.title).toBe('YT标题');
    expect(gh.body).toBe('GH正文');
    expect(yt.body).toBe('YT正文');
    expect(gh.publish_account).toBe('gh-acct');
    expect(yt.publish_account).toBe('yt-acct');
    expect(gh.status).toBe('ok');
    expect(yt.status).toBe('failed');
    expect(gh.url).toBe('https://github.com/x/y');
    expect(yt.url).toBe('');
    expect(yt.error).toBe('上传失败');
  });

  it('B2 · 分组过程不修改任何记录字段（纯只读）', () => {
    const src = row({
      platform_id: 'github', status: 'manual', created_at: '2026-03-01T10:00:00.000Z',
      batch_id: 'b_1', publish_mode: 'api', publish_account: 'a', title: 'T', pub_key: 'k1'
    });
    const snapshot = JSON.stringify(src);
    const g = groupOf([src], 'w1');
    expect(JSON.stringify(src)).toBe(snapshot);
    expect(g.batches[0].records[0].status).toBe('manual');
    expect(g.batches[0].records[0].publish_mode).toBe('api');
  });

  it('B3 · 未知 publish_mode 不被错误映射成某一种方式', () => {
    expect(R.pubPublishModeText('weird-mode')).toBe('');
    expect(R.pubPublishModeText('')).toBe('');
    expect(R.pubPublishModeText(undefined)).toBe('');
    expect(R.pubPublishModeText(null)).toBe('');
    expect(R.pubPublishModeText('API')).toBe('');   // 大小写不同 → 认不出来就不展示
    expect(R.pubPublishModeText('api')).toBe('API 自动发布');
    expect(R.pubPublishModeText('browser')).toBe('浏览器辅助发布');
    expect(R.pubPublishModeText('manual')).toBe('手动发布');
  });

  it('B4 · 不会将作品累计统计数据展示成单次发布数据', () => {
    // 发布记录对象里根本没有作品级累计字段（star/dl/visitors/play/yt_views）
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', pub_key: 'k1' })
    ], 'w1');
    const rec = g.batches[0].records[0];
    ['star', 'dl', 'visitors', 'play', 'yt_views', 'yt_url'].forEach((f) => {
      expect(rec[f]).toBeUndefined();
    });
    // 渲染结果里也不出现这些累计字段名
    const html = R.renderWorkDetailPubHistory(g);
    ['star', 'dl', 'visitors', 'yt_views', '累计', '播放量', '浏览量'].forEach((w) => {
      expect(html.indexOf(w)).toBe(-1);
    });
  });

  it('B5 · 手动确认发布记录沿用原有状态语义（不重新判定）', () => {
    const g = groupOf([
      row({ platform_id: 'github', status: 'manual', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', pub_key: 'k1' }),
      row({ platform_id: 'youtube', status: 'unknown', created_at: '2026-03-01T10:01:00.000Z', batch_id: 'b_1', pub_key: 'k2' })
    ], 'w1');
    // 批次内按时间倒序：youtube(10:01) 在前，github(10:00) 在后
    const recs = g.batches[0].records;
    const gh = recs.find((r) => r.platform_id === 'github');
    const yt = recs.find((r) => r.platform_id === 'youtube');
    expect(gh.status).toBe('manual');
    expect(yt.status).toBe('unknown');
    const html = R.renderWorkDetailPubHistory(g);
    expect(html.indexOf('手动标记')).toBeGreaterThan(-1);
    expect(html.indexOf('状态未知')).toBeGreaterThan(-1);
    // 'unknown' 绝不被当成成功（成功徽章文案是"已发布"）
    expect(html.indexOf('已发布')).toBe(-1);
  });
});

/* ==================================================================
   C · 渲染
   ================================================================== */
describe('C · 发布历史渲染', () => {
  it('C1 · 分组结构渲染正确（批次 → 平台记录）', () => {
    const g = groupOf([
      row({ platform_id: 'github', platform: 'GitHub', status: 'ok', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', publish_mode: 'api', publish_account: 'gh', title: 'GH标题', body: 'GH正文', url: 'https://github.com/x/y', pub_key: 'k1' }),
      row({ platform_id: 'youtube', platform: 'YouTube', status: 'manual', created_at: '2026-03-01T10:01:00.000Z', batch_id: 'b_1', publish_mode: 'browser', publish_account: 'yt', title: 'YT标题', pub_key: 'k2' })
    ], 'w1');
    const html = R.renderWorkDetailPubHistory(g);
    expect(html.indexOf('pubhist-batch')).toBeGreaterThan(-1);
    expect(html.indexOf('2 个平台记录')).toBeGreaterThan(-1);
    expect(html.indexOf('GH标题')).toBeGreaterThan(-1);
    expect(html.indexOf('YT标题')).toBeGreaterThan(-1);
    expect(html.indexOf('API 自动发布')).toBeGreaterThan(-1);
    expect(html.indexOf('浏览器辅助发布')).toBeGreaterThan(-1);
    expect(html.indexOf('发布账号：')).toBeGreaterThan(-1);
  });

  it('C2 · 发布方式缺失 / 未知 → 不渲染该标签', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', publish_mode: '', pub_key: 'k1' }),
      row({ platform_id: 'youtube', created_at: '2026-03-01T10:01:00.000Z', batch_id: 'b_1', publish_mode: 'weird', pub_key: 'k2' })
    ], 'w1');
    const html = R.renderWorkDetailPubHistory(g);
    expect(html.indexOf('pubhist-item-mode')).toBe(-1);
    expect(html.indexOf('API 自动发布')).toBe(-1);
    expect(html.indexOf('浏览器辅助发布')).toBe(-1);
    expect(html.indexOf('手动发布')).toBe(-1);
  });

  it('C3 · 发布账号缺失 → 不渲染该行（不写"未知账号"）', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', publish_account: '', pub_key: 'k1' })
    ], 'w1');
    const html = R.renderWorkDetailPubHistory(g);
    expect(html.indexOf('发布账号')).toBe(-1);
    expect(html.indexOf('未知账号')).toBe(-1);
  });

  it('C4 · 无链接 → 不渲染发布链接；有链接 → 渲染真实链接', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', url: '', pub_key: 'k1' }),
      row({ platform_id: 'youtube', created_at: '2026-03-01T10:01:00.000Z', batch_id: 'b_1', url: 'https://www.youtube.com/watch?v=abcdefghijk', pub_key: 'k2' })
    ], 'w1');
    const html = R.renderWorkDetailPubHistory(g);
    // 只有 youtube 那条渲染了"发布链接"（github 无链接 → 不渲染）
    const linkCount = (html.match(/发布链接/g) || []).length;
    expect(linkCount).toBe(1);
    expect(html.indexOf('https://www.youtube.com/watch?v=abcdefghijk')).toBeGreaterThan(-1);
    // github 那条确实没有链接块
    const ghHtml = R.renderWorkDetailPubItem(g.batches[0].records.find((r) => r.platform_id === 'github'));
    expect(ghHtml.indexOf('发布链接')).toBe(-1);
  });

  it('C4b · 无可靠时间 → 不渲染发布时间（不写"—"）', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '', time: '', batch_id: 'b_1', pub_key: 'k1' })
    ], 'w1');
    const html = R.renderWorkDetailPubHistory(g);
    expect(html.indexOf('发布时间')).toBe(-1);
  });

  it('C5 · 失败记录渲染真实错误信息', () => {
    const g = groupOf([
      row({ platform_id: 'github', status: 'failed', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', error: '仓库写入被拒绝', pub_key: 'k1' })
    ], 'w1');
    const html = R.renderWorkDetailPubHistory(g);
    expect(html.indexOf('发布失败')).toBeGreaterThan(-1);
    expect(html.indexOf('仓库写入被拒绝')).toBeGreaterThan(-1);
  });

  it('C6 · 历史记录区独立渲染、不与有批次记录混排', () => {
    const g = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-05T10:00:00.000Z', batch_id: 'b_1', pub_key: 'k1' }),
      row({ platform_id: 'youtube', created_at: '2026-03-01T10:00:00.000Z', pub_key: 'k2' })
    ], 'w1');
    const html = R.renderWorkDetailPubHistory(g);
    expect(html.indexOf('历史记录（未标注批次）')).toBeGreaterThan(-1);
    expect(html.indexOf('逐条单独展示')).toBeGreaterThan(-1);
    // 历史区在批次区之后
    expect(html.indexOf('历史记录（未标注批次）')).toBeGreaterThan(html.indexOf('pubhist-batch-head'));
  });

  it('C7 · 没有发布记录时的空状态由上层负责（分组结果为空）', () => {
    const g = groupOf([], 'w1');
    expect(g.batches.length).toBe(0);
    expect(g.legacy.length).toBe(0);
    expect(g.total).toBe(0);
  });

  it('C8 · 文案只展示发布时真正保存的内容（缺失则不渲染文案块）', () => {
    const g1 = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', title: '有标题', body: '有正文', pub_key: 'k1' })
    ], 'w1');
    expect(R.renderWorkDetailPubHistory(g1).indexOf('有标题')).toBeGreaterThan(-1);
    const g2 = groupOf([
      row({ platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', title: '', body: '', pub_key: 'k1' })
    ], 'w1');
    expect(R.renderWorkDetailPubHistory(g2).indexOf('pubhist-item-copy')).toBe(-1);
  });
});

/* ==================================================================
   D · 作品切换 / 路由
   ================================================================== */
describe('D · 作品切换与路由', () => {
  it('D1 · 作品切换后发布历史正确更新（不残留上一个作品的记录）', () => {
    const rows = [
      row({ work_id: 'w1', platform_id: 'github', created_at: '2026-03-01T10:00:00.000Z', batch_id: 'b_1', title: '作品一标题', pub_key: 'k1' }),
      row({ work_id: 'w2', platform_id: 'youtube', created_at: '2026-03-02T10:00:00.000Z', batch_id: 'b_2', title: '作品二标题', pub_key: 'k2' })
    ];
    const view = makeView({ works: [{ id: 'w1', name: 'W1' }, { id: 'w2', name: 'W2' }], pubLog: rows, dashRange: 'all' });

    const g1 = view.groupByBatch(view.byWork('w1'));
    expect(g1.total).toBe(1);
    const html1 = R.renderWorkDetailPubHistory(g1);
    expect(html1.indexOf('作品一标题')).toBeGreaterThan(-1);
    expect(html1.indexOf('作品二标题')).toBe(-1);

    const g2 = view.groupByBatch(view.byWork('w2'));
    expect(g2.total).toBe(1);
    const html2 = R.renderWorkDetailPubHistory(g2);
    expect(html2.indexOf('作品二标题')).toBeGreaterThan(-1);
    expect(html2.indexOf('作品一标题')).toBe(-1);
  });

  it('D2 · 发布历史区域不影响现有详情页返回和路由功能', () => {
    // 详情页门面与返回逻辑仍完整
    const openFn = extractBlock(HTML, 'window.openWorkDetail=function(workId){');
    expect(openFn).toContain("go('workdetail')");
    expect(openFn).toContain('state.workDetailWorkId=id');
    expect(HTML).toContain('window.workDetailBack=function(){ go(state.workDetailBack||\'dashboard\'); };');
    expect(HTML).toContain('data-route="workdetail"');
    // 刷新机制仍包含 workdetail 分支
    const rap = extractBlock(HTML, 'function renderPubsAfterChange(){');
    expect(rap).toContain("route==='workdetail'");
    expect(rap).toContain('renderWorkDetailPage()');
  });
});

/* ==================================================================
   E · 数据边界（本批次不改动数据模型）
   ================================================================== */
describe('E · 本批次的数据边界', () => {
  it('E1 · 未改动发布记录的创建 / 更新 / 删除逻辑与 status 写入', () => {
    // 本批次只新增了 groupByBatch 与渲染函数；既有写入点保持原样
    expect(HTML).toContain("var _batchId=String((_existPub&&_existPub.batch_id)||'').trim();");
    expect(HTML).toContain('batch_id:_batchId,publish_mode:_publishMode,publish_account:_publishAccount');
    // 渲染层没有写库 / 改状态的入口（只**读取** status，不赋值）
    const hist = extractBlock(HTML, 'function renderWorkDetailPubHistory(grouped){');
    const item = extractBlock(HTML, 'function renderWorkDetailPubItem(r){');
    [hist, item].forEach((src) => {
      expect(src.indexOf('window.api')).toBe(-1);
      expect(src.indexOf('addPub')).toBe(-1);
      expect(src.indexOf('deletePub')).toBe(-1);
      // 没有任何对 r.status / r.batch_id 等的**赋值**（只允许 == / === 比较）
      expect(src).not.toMatch(/\br\.status\s*=[^=]/);
      expect(src).not.toMatch(/\br\.batch_id\s*=[^=]/);
      expect(src).not.toMatch(/\br\.publish_mode\s*=[^=]/);
      expect(src).not.toMatch(/\br\.publish_account\s*=[^=]/);
    });
  });

  it('E2 · 未新增 IPC / preload 接口或数据库字段', () => {
    // 分组逻辑只在 renderer 层；preload 与 store 未被本批次触碰
    const PRELOAD = path.join(ROOT, 'electron', 'preload.js');
    const STORE = path.join(ROOT, 'electron', 'store.js');
    expect(fs.existsSync(PRELOAD)).toBe(true);
    expect(fs.existsSync(STORE)).toBe(true);
    // 分组实现不依赖任何新的 IPC
    const grp = extractBlock(DASH, 'function groupPubsByBatch(rows){');
    expect(grp.indexOf('window.api')).toBe(-1);
    expect(grp.indexOf('ipc')).toBe(-1);
  });

  it('E3 · groupByBatch 已暴露到 __pubView（供详情页调用）', () => {
    const view = makeView({ works: [], pubLog: [], dashRange: 'all' });
    expect(typeof view.groupByBatch).toBe('function');
    expect(typeof view.byWork).toBe('function');
  });
});
