'use strict';

const {
  createVoiceCredentialStore,
  createMemoryBackend,
  secretAccount,
  ACCOUNT_PREFIX,
  DEFAULT_SLOT
} = require('../electron/voice/credentials');

const SECRET = 'sk-voice-test-SECRET-value-1234567890';

describe('Phase 2A voice credentials', () => {
  it('stores, reads and reports status without exposing the secret', async () => {
    const backend = createMemoryBackend();
    const audit = [];
    const store = createVoiceCredentialStore({ backend, audit: function (e) { audit.push(e); } });
    const res = await store.setApiKey('mock-online', SECRET);
    expect(res.ok).toBe(true);
    expect(res.providerId).toBe('mock-online');
    expect(res.configured).toBe(true);
    expect(JSON.stringify(res)).not.toContain(SECRET);
    expect(res.updatedAt).toBeTruthy();

    expect(await store.getApiKey('mock-online')).toBe(SECRET);
    expect(backend.map.get('voice-cred:mock-online:api-key')).toBe(SECRET);

    const status = await store.getStatus('mock-online');
    expect(status).toEqual(expect.objectContaining({ providerId: 'mock-online', slot: 'api-key', configured: true }));
    expect(JSON.stringify(status)).not.toContain(SECRET);
    expect(JSON.stringify(await store.listStatuses(['mock-online']))).not.toContain(SECRET);
    expect(JSON.stringify(audit)).not.toContain(SECRET);
  });

  it('never reads, reuses or deletes the generic llm-api-key slot', async () => {
    const backend = createMemoryBackend({ 'llm-api-key': 'llm-key-must-stay-untouched' });
    const store = createVoiceCredentialStore({ backend });
    await store.setApiKey('mock-online', SECRET);
    expect(await store.getApiKey('mock-online')).toBe(SECRET);
    await store.deleteAll('mock-online');
    expect(backend.map.get('llm-api-key')).toBe('llm-key-must-stay-untouched');
    const accountsTouched = backend.calls.map(function (c) { return c.account; });
    expect(accountsTouched.some(function (a) { return a === 'llm-api-key'; })).toBe(false);
    // Default provider slot never collides with llm-api-key.
    expect(secretAccount('mock-online', DEFAULT_SLOT)).toBe(ACCOUNT_PREFIX + 'mock-online:api-key');
  });

  it('rejects forbidden/unsafe slots and provider ids', async () => {
    const store = createVoiceCredentialStore({ backend: createMemoryBackend() });
    await expect(store.getSecret('mock-online', { slot: 'llm-api-key' })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(store.setSecret('../escape', 'x')).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(store.setSecret('Verified', 'x')).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(store.setSecret('mock-online', 'x', { slot: 'bad slot' })).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('supports credential rotation with metadata and replaces the old value', async () => {
    let t = 1000;
    const store = createVoiceCredentialStore({
      backend: createMemoryBackend(),
      now: function () { t += 1000; return t; }
    });
    await store.setApiKey('mock-online', 'old-secret');
    const status1 = await store.getStatus('mock-online');
    expect(status1.rotatedAt).toBeNull();
    const rot = await store.rotateSecret('mock-online', SECRET);
    expect(rot.rotated).toBe(true);
    expect(JSON.stringify(rot)).not.toContain(SECRET);
    expect(await store.getApiKey('mock-online')).toBe(SECRET);
    const status2 = await store.getStatus('mock-online');
    expect(status2.rotatedAt).toBeTruthy();
    expect(status2.updatedAt).not.toBe(status1.updatedAt);
    await expect(store.rotateSecret('mock-online', '')).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('deletes credentials when set empty and on deleteSecret/deleteAll', async () => {
    const backend = createMemoryBackend();
    const store = createVoiceCredentialStore({ backend });
    await store.setSecret('mock-online', SECRET, { slot: 'secondary' });
    expect(await store.getSecret('mock-online', { slot: 'secondary' })).toBe(SECRET);
    await store.setSecret('mock-online', '', { slot: 'secondary' });
    expect(await store.getSecret('mock-online', { slot: 'secondary' })).toBeNull();
    await store.setApiKey('mock-online', SECRET);
    await store.deleteSecret('mock-online');
    expect(await store.getApiKey('mock-online')).toBeNull();
    expect((await store.getStatus('mock-online')).configured).toBe(false);
    await store.setApiKey('mock-online', SECRET);
    await store.deleteAll('mock-online');
    expect(backend.map.has('voice-cred-meta:mock-online')).toBe(false);
  });

  it('migrates plaintext provider config into secure slots and strips secrets', async () => {
    const backend = createMemoryBackend();
    const store = createVoiceCredentialStore({ backend });
    const legacy = {
      activeProvider: 'mock-online',
      providers: {
        'mock-online': { apiKey: SECRET, baseUrl: 'https://api.example.test', slot: 'api-key' },
        'other-online': { token: 'token-secret-value' },
        '../bad': { apiKey: 'should-skip' },
        'clean-provider': { baseUrl: 'https://clean.example.test' }
      }
    };
    const snapshot = JSON.stringify(legacy);
    const report = await store.migrateLegacyConfig(legacy);
    expect(JSON.stringify(legacy)).toBe(snapshot); // input untouched
    expect(report.sanitized.providers['mock-online']).toEqual({ baseUrl: 'https://api.example.test' });
    expect(report.sanitized.providers['other-online']).toEqual({});
    expect(JSON.stringify(report)).not.toContain(SECRET);
    expect(JSON.stringify(report)).not.toContain('token-secret-value');
    expect(report.migrated.map(function (m) { return m.providerId; })).toEqual(expect.arrayContaining(['mock-online', 'other-online']));
    expect(report.skipped.some(function (s) { return s.providerId === '../bad'; })).toBe(true);
    expect(await store.getApiKey('mock-online')).toBe(SECRET);
    expect(await store.getSecret('other-online', { slot: 'token' })).toBe('token-secret-value');
    expect(backend.map.has('llm-api-key')).toBe(false);
  });

  it('does not leak secrets in thrown backend errors', async () => {
    const backend = {
      async set() { throw new Error('backend exploded while saving ' + SECRET); },
      async get() { throw new Error('backend exploded while reading ' + SECRET); },
      async delete() { return true; }
    };
    const store = createVoiceCredentialStore({ backend });
    let caught = null;
    try { await store.setApiKey('mock-online', SECRET); } catch (e) { caught = e; }
    expect(caught).toBeTruthy();
    expect(caught.code).toBe('provider_unavailable');
    expect(String(caught.message)).not.toContain(SECRET);
    expect(JSON.stringify(caught)).not.toContain(SECRET);
    let caught2 = null;
    try { await store.getApiKey('mock-online'); } catch (e) { caught2 = e; }
    expect(caught2).toBeTruthy();
    expect(String(caught2.message)).not.toContain(SECRET);
  });

  it('refuses to run in an Electron renderer context', async () => {
    const prevType = process.type;
    process.type = 'renderer';
    try {
      expect(function () { createVoiceCredentialStore({ backend: createMemoryBackend() }); }).toThrow(/main process/);
    } finally {
      if (prevType === undefined) delete process.type;
      else process.type = prevType;
    }
  });

  it('uses namespaced accounts per provider and slot', () => {
    expect(secretAccount('mock-one')).toBe('voice-cred:mock-one:api-key');
    expect(secretAccount('mock-two', 'refresh-token')).toBe('voice-cred:mock-two:refresh-token');
    expect(secretAccount('mock-one')).not.toBe('llm-api-key');
  });
});
