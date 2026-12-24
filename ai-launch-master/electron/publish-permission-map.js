'use strict';
// Rokit · 平台 → 权限代码映射
//
// 任务 ROKIT-STAGE4-PUBLISH-PERMISSION-001。
//
// 这是「平台 id → 服务端权限代码」的唯一映射源。
// 桌面端的 13 个联网发布平台（electron/publishers.js 的 adapters 键）与
// 平台侧的 13 个 `publish.*` 权限代码**一一对应**。
//
// 为什么单独成文件：
//   1. 权限判定必须**唯一**、可审计 —— 散落在各平台分支里必然出现漏网之鱼；
//   2. 平台 id 与权限代码的对应关系是**产品约定**，需要能单独核对；
//   3. 未来接入新平台时，只需在此登记一处。

/**
 * 平台 id → 权限代码。
 *
 * 命名规范：`publish.<platformId>`（基线 §6.1）。
 * 例外说明：
 *   · `wechat`（微信公众号）→ `publish.wechat_official`
 *     —— 公众号与视频号是两套接口、两套权限；桌面端当前只接入公众号。
 *   · `x`（X / Twitter）→ `publish.x`
 */
const PLATFORM_PERMISSION = {
  github: 'publish.github',
  youtube: 'publish.youtube',
  wechat: 'publish.wechat_official',
  x: 'publish.x',
  v2ex: 'publish.v2ex',
  juejin: 'publish.juejin',
  facebook: 'publish.facebook',
  xiaohongshu: 'publish.xiaohongshu',
  douyin: 'publish.douyin',
  bili: 'publish.bili',
  jike: 'publish.jike',
  zhihu: 'publish.zhihu',
  producthunt: 'publish.producthunt'
};

/** 平台 id → 平台中文名（用于错误提示与后台展示）。 */
const PLATFORM_LABELS = {
  github: 'GitHub',
  youtube: 'YouTube',
  wechat: '微信公众号',
  x: 'X (Twitter)',
  v2ex: 'V2EX',
  juejin: '掘金',
  facebook: 'Facebook',
  xiaohongshu: '小红书',
  douyin: '抖音',
  bili: '哔哩哔哩',
  jike: '即刻',
  zhihu: '知乎',
  producthunt: 'Product Hunt'
};

/**
 * 取平台对应的权限代码。
 *
 * @param {string} platformId
 * @returns {string|null} 未知平台返回 null（**不放行**，由调用方拒绝）
 */
function permissionForPlatform(platformId) {
  const key = String(platformId || '').trim().toLowerCase();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(PLATFORM_PERMISSION, key)
    ? PLATFORM_PERMISSION[key]
    : null;
}

/** 平台中文名（未知平台回落到原始 id）。 */
function labelForPlatform(platformId) {
  const key = String(platformId || '').trim().toLowerCase();
  return PLATFORM_LABELS[key] || key || '未知平台';
}

/** 是否是已知平台。 */
function isKnownPlatform(platformId) {
  return permissionForPlatform(platformId) !== null;
}

/** 全部平台 id。 */
function allPlatformIds() {
  return Object.keys(PLATFORM_PERMISSION);
}

module.exports = {
  PLATFORM_PERMISSION,
  PLATFORM_LABELS,
  permissionForPlatform,
  labelForPlatform,
  isKnownPlatform,
  allPlatformIds
};
