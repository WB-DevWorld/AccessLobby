// Read-only current-Keycloak connectivity inspection; never starts a sign-in.
import { createPublicKey } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const expectedNode = '24.22.3';
const requestMilliseconds = 5000;
const totalMilliseconds = 20000;
const metadataBytes = 262144;
const healthBytes = 8192;

class Refusal extends Error {
  constructor(category, status) { super(category); this.category = category; this.status = status; }
}

function configuredUrl(value, originOnly = false) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\%]/.test(value)) throw new Refusal('configuration_invalid');
  let url;
  try { url = new URL(value); } catch { throw new Refusal('configuration_invalid'); }
  if (url.username || url.password || url.search || url.hash ||
      !['https:', 'http:'].includes(url.protocol) ||
      url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname) ||
      originOnly && url.pathname !== '/' || url.pathname.includes('//') ||
      value.includes('/./') || value.includes('/../')) throw new Refusal('configuration_invalid');
  return url;
}

function configuration(env) {
  const issuer = configuredUrl(env.OIDC_ISSUER);
  const api = configuredUrl(env.ACCESSLOBBY_API_URL);
  configuredUrl(env.CONSUMER_ORIGIN, true);
  if (typeof env.OIDC_CLIENT_ID !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(env.OIDC_CLIENT_ID) ||
      issuer.href !== env.OIDC_ISSUER || issuer.href.endsWith('/') || api.pathname !== '/') throw new Refusal('configuration_invalid');
  return { issuer: env.OIDC_ISSUER, issuerOrigin: issuer.origin, api: api.origin };
}

export function transportCategory(error, signal) {
  if (signal.aborted) return 'deadline_exceeded';
  const codes = new Set();
  for (let item = error, depth = 0; item && depth < 6; item = item.cause, depth++) codes.add(item.code);
  if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].some(code => codes.has(code))) return 'dns_unavailable';
  if (['ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID', 'ERR_SSL_WRONG_VERSION_NUMBER'].some(code => codes.has(code))) return 'tls_untrusted_or_invalid';
  return 'transport_unavailable';
}

async function readJson(url, maximum, totalSignal) {
  const signal = AbortSignal.any([totalSignal, AbortSignal.timeout(requestMilliseconds)]);
  let response, reader;
  try {
    response = await fetch(url, { method: 'GET', redirect: 'manual', credentials: 'omit',
      headers: { accept: 'application/json' }, signal });
    if (response.status >= 300 && response.status < 400) throw new Refusal('redirect_refused', response.status);
    if (response.status !== 200) throw new Refusal('http_unavailable', response.status);
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) throw new Refusal('json_content_type_invalid');
    reader = response.body?.getReader();
    if (!reader) throw new Refusal('json_shape_invalid');
    const chunks = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new Refusal('response_too_large');
      chunks.push(value);
    }
    let parsed;
    try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { throw new Refusal('json_shape_invalid'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Refusal('json_shape_invalid');
    return parsed;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(transportCategory(error, signal));
  } finally {
    // Never wait for an optional cancellation to finish beyond the read deadline.
    if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); }
    else if (response?.body) void response.body.cancel().catch(() => {});
  }
}

function discovery(document, config) {
  if (document.issuer !== config.issuer) throw new Refusal('issuer_mismatch');
  const suffixes = { authorization_endpoint: 'auth', token_endpoint: 'token',
    jwks_uri: 'certs', end_session_endpoint: 'logout' };
  // This is the existing installed native Keycloak profile, not generic OIDC
  // endpoint discovery. No metadata-selected alternate path is requested.
  for (const [name, suffix] of Object.entries(suffixes)) {
    if (document[name] !== `${config.issuer}/protocol/openid-connect/${suffix}`) throw new Refusal('metadata_endpoint_mismatch');
  }
  if (!Array.isArray(document.id_token_signing_alg_values_supported) ||
      !document.id_token_signing_alg_values_supported.includes('RS256') ||
      !Array.isArray(document.code_challenge_methods_supported) ||
      !document.code_challenge_methods_supported.includes('S256')) throw new Refusal('metadata_profile_unsupported');
}

function publicKeys(document) {
  if (!Array.isArray(document.keys) || document.keys.length < 1 || document.keys.length > 64 ||
      document.keys.some(key => !key || typeof key !== 'object' || Array.isArray(key))) throw new Refusal('jwks_shape_invalid');
  const ids = new Set();
  let supported = 0;
  for (const key of document.keys) {
    if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some(name => Object.hasOwn(key, name))) throw new Refusal('jwks_private_material_refused');
    if (key.kty !== 'RSA' || key.alg !== undefined && key.alg !== 'RS256' || key.use !== undefined && key.use !== 'sig') continue;
    if (key.key_ops !== undefined && (!Array.isArray(key.key_ops) || !key.key_ops.includes('verify'))) continue;
    if (typeof key.kid !== 'string' || !key.kid || key.kid.length > 256 || ids.has(key.kid) ||
        typeof key.n !== 'string' || !/^[a-zA-Z0-9_-]{342,1366}$/.test(key.n) ||
        typeof key.e !== 'string' || !/^[a-zA-Z0-9_-]{1,16}$/.test(key.e)) throw new Refusal('jwks_key_invalid');
    try {
      const publicKey = createPublicKey({ key, format: 'jwk' });
      if (publicKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyDetails.modulusLength < 2048) throw new Error();
    } catch { throw new Refusal('jwks_key_invalid'); }
    ids.add(key.kid);
    supported++;
  }
  if (!supported) throw new Refusal('jwks_supported_key_absent');
}

function health(document, expectedStatus) {
  if (document.status !== expectedStatus) throw new Refusal('health_shape_invalid');
  if (typeof document.version !== 'string' || !/^[a-f0-9]{40}$/.test(document.version)) throw new Refusal('api_source_version_unconfirmed');
  return document.version;
}

export async function inspectRuntime(env = process.env) {
  const report = { contract: 'accesslobby.consumer-runtime-inspection.v1', profile: 'installed_native_keycloak',
    passed: false, runtimeVersion: /^[0-9]+\.[0-9]+\.[0-9]+$/.test(process.versions.node) ? process.versions.node : 'unconfirmed',
    testedRuntimeVersion: expectedNode, exactTestedRuntime: process.versions.node === expectedNode,
    runtimeSecurityQualified: false, checks: [], requests: 0,
    originalCallbackCause: 'UNKNOWN', iamEngineVersion: 'NOT_OBSERVED',
    authenticationExercised: false, installationChanged: false };
  if (!/^24\.[0-9]+\.[0-9]+$/.test(process.versions.node) || typeof fetch !== 'function' ||
      typeof AbortSignal.any !== 'function' || typeof AbortSignal.timeout !== 'function' || typeof TextDecoder !== 'function') {
    report.checks.push({ stage: 'runtime', result: 'fail', category: 'node_version_unsupported' });
    return report;
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED !== undefined && env.NODE_TLS_REJECT_UNAUTHORIZED !== '1') {
    report.checks.push({ stage: 'runtime', result: 'fail', category: 'tls_verification_disabled_or_unsupported' });
    return report;
  }
  let config;
  try { config = configuration(env); }
  catch { report.checks.push({ stage: 'configuration', result: 'fail', category: 'configuration_invalid' }); return report; }
  const totalSignal = AbortSignal.timeout(totalMilliseconds);
  const check = async (stage, url, maximum, validate) => {
    if (totalSignal.aborted) {
      report.checks.push({ stage, result: 'not_run', category: 'total_deadline_exceeded' }); return;
    }
    report.requests++;
    try {
      const document = await readJson(url, maximum, totalSignal);
      const result = validate(document);
      report.checks.push({ stage, result: 'pass', category: 'current_read_verified' });
      return result ?? true;
    } catch (error) {
      report.checks.push({ stage, result: 'fail', category: error instanceof Refusal ? error.category : 'inspection_failed',
        ...(error instanceof Refusal && error.status ? { status: error.status } : {}) });
    }
  };
  const metadata = await check('discovery', `${config.issuer}/.well-known/openid-configuration`, metadataBytes,
    document => discovery(document, config));
  if (metadata) await check('jwks', `${config.issuer}/protocol/openid-connect/certs`, metadataBytes, publicKeys);
  else report.checks.push({ stage: 'jwks', result: 'not_run', category: 'discovery_unconfirmed' });
  const live = await check('api_live', `${config.api}/health/live`, healthBytes, document => health(document, 'ok'));
  const ready = await check('api_ready', `${config.api}/health/ready`, healthBytes, document => health(document, 'ready'));
  if (typeof live === 'string' && typeof ready === 'string' && live !== ready) {
    report.checks.push({ stage: 'api_source', result: 'fail', category: 'api_source_version_mismatch' });
  }
  report.passed = report.checks.every(value => value.result === 'pass');
  return report;
}

const directFile = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const directStdin = process.argv[1] === '-' && fileURLToPath(import.meta.url) === resolve(process.cwd(), '[eval1]');
if (directFile || directStdin) {
  const report = process.argv.length === 2 ? await inspectRuntime().catch(() => ({
    contract: 'accesslobby.consumer-runtime-inspection.v1', passed: false,
    checks: [{ stage: 'inspection', result: 'fail', category: 'inspection_failed' }],
    originalCallbackCause: 'UNKNOWN', authenticationExercised: false, installationChanged: false,
  })) : {
    contract: 'accesslobby.consumer-runtime-inspection.v1', passed: false,
    checks: [{ stage: 'configuration', result: 'fail', category: 'arguments_refused' }],
    originalCallbackCause: 'UNKNOWN', authenticationExercised: false, installationChanged: false,
  };
  // A native DNS lookup can outlive an aborted Fetch in a Node worker. This
  // standalone read-only command ends after its one report is flushed; it has
  // no credentials, local state, delivery receipt or mutation to finish.
  process.stdout.once('error', () => process.exit(1));
  process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(report.passed ? 0 : 1));
}
