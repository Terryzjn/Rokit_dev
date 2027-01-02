'use strict';

// ROKIT-ONLINE-VOICE-MULTI-PROVIDER-IMPLEMENTATION-001
// 能力目录 <-> 语音适配器一致性回归。
// 独立审查 M3：目录曾声明适配器会拒绝的区域（eu-central-1）与已删除音色，
// 会让可用性判断不真实。本测试锁定「目录不得宣称适配器不支持的区域 / 音色 / 模型」。
// 纯离线：只读取模块导出与目录，不联网、不触碰任何凭据。

const path = require('path');
const catalog = require('../electron/ai/capability-catalog');

// 模块清单直接取自 providers/index.js 的权威导出，新增引擎无需再改本测试。
const MODULE_FILES = require('../electron/voice/providers/index').ONLINE_PROVIDER_MODULE_IDS.slice();

// 同一模块导出多个描述符时，区域列表按描述符区分（全球 / 中国区）。
const REGION_EXPORT_BY_PROVIDER_ID = {
  'minimax-native-ws': 'SUPPORTED_REGIONS',
  'minimax-native-cn-ws': 'CN_SUPPORTED_REGIONS'
};

function buildAdapterIndex() {
  const byId = {};
  for (const file of MODULE_FILES) {
    const mod = require(path.join(__dirname, '..', 'electron', 'voice', 'providers', file + '.js'));
    const descriptors = [mod.PROVIDER_DESCRIPTOR, mod.GLOBAL_PROVIDER_DESCRIPTOR, mod.CN_PROVIDER_DESCRIPTOR].filter(Boolean);
    for (const d of descriptors) {
      if (!d || !d.id) continue;
      byId[d.id] = { file: file, mod: mod };
    }
  }
  return byId;
}

function adapterRegions(entry, providerId) {
  const key = REGION_EXPORT_BY_PROVIDER_ID[providerId] || 'SUPPORTED_REGIONS';
  const v = entry.mod[key];
  return Array.isArray(v) ? v : null;
}

describe('能力目录与语音适配器一致性', function () {
  const adapters = buildAdapterIndex();
  // 只覆盖声明了音色列表的语音合成能力：克隆 / 未试点能力按设计不携带音色与模型清单。
  const caps = catalog.listCapabilities({}).filter(function (c) {
    return c && c.surface === 'voice-online' && c.implementationStatus === 'implemented' &&
      Array.isArray(c.voices) && c.voices.length > 0;
  });

  it('每个已实现且声明音色的语音能力都能找到对应适配器', function () {
    expect(caps.length).toBeGreaterThan(0);
    for (const c of caps) {
      expect(adapters[c.providerId], '缺少适配器：' + c.capabilityId + ' / ' + c.providerId).toBeTruthy();
    }
  });

  it('目录区域不得超出适配器支持的区域', function () {
    for (const c of caps) {
      const entry = adapters[c.providerId];
      if (!entry) continue;
      const regions = adapterRegions(entry, c.providerId);
      if (!regions) continue;
      const catalogRegions = (c.requirements && c.requirements.regions) || [];
      const unsupported = catalogRegions.filter(function (r) { return regions.indexOf(r) < 0; });
      expect(unsupported, c.capabilityId + ' 目录区域超出适配器：' + JSON.stringify(unsupported)).toEqual([]);
    }
  });

  it('目录音色不得超出适配器支持的音色', function () {
    for (const c of caps) {
      const entry = adapters[c.providerId];
      if (!entry || !Array.isArray(entry.mod.VOICE_IDS)) continue;
      const unsupported = c.voices.filter(function (v) { return entry.mod.VOICE_IDS.indexOf(v) < 0; });
      expect(unsupported, c.capabilityId + ' 目录音色超出适配器：' + JSON.stringify(unsupported)).toEqual([]);
    }
  });

  it('目录模型不得超出适配器支持的模型', function () {
    for (const c of caps) {
      const entry = adapters[c.providerId];
      if (!entry || !Array.isArray(entry.mod.MODEL_IDS) || !Array.isArray(c.models)) continue;
      const unsupported = c.models.filter(function (m) { return entry.mod.MODEL_IDS.indexOf(m) < 0; });
      expect(unsupported, c.capabilityId + ' 目录模型超出适配器：' + JSON.stringify(unsupported)).toEqual([]);
    }
  });

  it('CosyVoice：目录与适配器完全一致（区域与音色回归锁定）', function () {
    const cap = catalog.getCapability('tts:aliyun-cosyvoice.content');
    const cosy = require('../electron/voice/providers/cosyvoice-tts');
    expect(cap.requirements.regions).toEqual(cosy.SUPPORTED_REGIONS.slice());
    expect(cap.voices.slice().sort()).toEqual(cosy.VOICE_IDS.slice().sort());
    expect(cap.models.slice().sort()).toEqual(cosy.MODEL_IDS.slice().sort());
    expect(cap.requirements.regions).not.toContain('eu-central-1');
  });
});
