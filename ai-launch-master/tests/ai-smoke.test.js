'use strict';
const { createEnv, createCore, insertActiveCredential } = require('./helpers/ai-credential-fixture');

describe('AI registry fixture smoke', () => {
  let env;
  afterEach(() => { if (env) { env.cleanup(); env = null; } });

  it('creates sqlite store, migrates legacy llm key explicitly and resolves via lease', async () => {
    const legacy = new Map([['llm-api-key', 'sk-legacy-openai-123456']]);
    env = createEnv({ legacy });
    await env.service.initialize();
    const adopted = await env.service.adoptLegacy({
      sourceKind: 'llm-api-key',
      targetCapabilityId: 'llm:openai.chat',
      productScopeConfirm: true
    });
    expect(adopted.ok).toBe(true);
    expect(adopted.credentialId).toBeTruthy();
    expect(JSON.stringify(adopted)).not.toContain('sk-legacy-openai-123456');
    expect(legacy.get('llm-api-key')).toBe('sk-legacy-openai-123456');
    expect(env.backend._map.get('Rokit|ai-cred:' + adopted.credentialId + ':v1')).toBe('sk-legacy-openai-123456');

    const res = await env.service.resolveForUse({ capabilityId: 'llm:openai.chat', context: {} });
    expect(res.ok).toBe(true);
    expect(res.secretValue).toBe('sk-legacy-openai-123456');
    expect(JSON.stringify(res)).not.toContain('sk-legacy-openai-123456');
    expect(res.adapterType).toBe('bearer');
    const rel = await res.release();
    expect(rel.ok).toBe(true);
  });
});
