'use strict';

// In-memory auth adapter for AI provider requests (Phase 1).
// - Does not read the Credential Registry, does not log, does not persist.
// - The secret exists only on the current call stack / returned headers object.
// - Errors never contain the secret value.

const SUPPORTED_ADAPTERS = Object.freeze([
  'bearer',
  'x-goog-api-key',
  'x-api-key',
  'header',
  'query'
]);

function adapterError(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function setHeaderCaseInsensitive(headers, name, value) {
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) delete headers[k];
  }
  headers[name] = value;
}

function normalizeHeaders(headers) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {};
  const out = {};
  for (const k of Object.keys(headers)) {
    if (typeof k === 'string' && k) out[k] = headers[k];
  }
  return out;
}

function normalizeQuery(query) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) return {};
  const out = {};
  for (const k of Object.keys(query)) {
    if (typeof k === 'string' && k) out[k] = query[k];
  }
  return out;
}

function applyAuth(input) {
  const inp = input && typeof input === 'object' ? input : {};
  const adapterType = typeof inp.adapterType === 'string' ? inp.adapterType : '';
  const secret = inp.secret;
  if (typeof secret !== 'string' || !secret.trim()) {
    throw adapterError('secret_unavailable');
  }
  const headers = normalizeHeaders(inp.headers);
  const query = normalizeQuery(inp.query);

  switch (adapterType) {
    case 'bearer':
      setHeaderCaseInsensitive(headers, 'Authorization', 'Bearer ' + secret);
      break;
    case 'x-goog-api-key':
      setHeaderCaseInsensitive(headers, 'x-goog-api-key', secret);
      break;
    case 'x-api-key':
      setHeaderCaseInsensitive(headers, 'X-Api-Key', secret);
      break;
    case 'header': {
      const headerName = inp.headerName;
      if (typeof headerName !== 'string' || !/^[A-Za-z0-9-]+$/.test(headerName)) {
        throw adapterError('unsupported_auth_adapter');
      }
      setHeaderCaseInsensitive(headers, headerName, secret);
      break;
    }
    case 'query': {
      const param = typeof inp.queryParam === 'string' && /^[A-Za-z0-9_-]+$/.test(inp.queryParam)
        ? inp.queryParam : 'key';
      query[param] = secret;
      break;
    }
    default:
      throw adapterError('unsupported_auth_adapter');
  }

  return { headers: headers, query: query };
}

function getAuthHeaderName(adapterType) {
  switch (adapterType) {
    case 'bearer': return 'Authorization';
    case 'x-goog-api-key': return 'x-goog-api-key';
    case 'x-api-key': return 'X-Api-Key';
    default: return null;
  }
}

module.exports = {
  SUPPORTED_ADAPTERS: SUPPORTED_ADAPTERS,
  applyAuth: applyAuth,
  getAuthHeaderName: getAuthHeaderName
};
