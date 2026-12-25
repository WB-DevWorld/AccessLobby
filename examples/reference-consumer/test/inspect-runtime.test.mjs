import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, chmod } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const readerPath = fileURLToPath(new URL('../inspect-runtime.mjs', import.meta.url));
const forbidden = 'owned-private-diagnostic-marker';

// Starts about 30 Node processes one after another; a busy machine needs over 45 seconds. Each check below has its own time limit.
test('actual Node TLS reader bounds native public endpoints and categorical output', { timeout: 120000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'al-consumer-reader-'));
  const keyPath = join(directory, 'key.pem'), certPath = join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-sha256', '-days', '1',
    '-subj', '/CN=owned-consumer-reader', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' });
  await chmod(keyPath, 0o600);
  const jwk = { ...generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' }),
    kid: forbidden, alg: 'RS256', use: 'sig' };
  const source = await readFile(readerPath);
  let mode = 'positive', origin, issuer, requests = [];
  const timers = new Set();
  const json = (response, value, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value));
  };
  const server = createServer({ key: await readFile(keyPath), cert: await readFile(certPath) }, (request, response) => {
    const path = new URL(request.url, origin).pathname;
    requests.push({ method: request.method, path, authorization: request.headers.authorization, cookie: request.headers.cookie });
    const discoveryPath = '/realms/owned/.well-known/openid-configuration';
    const certsPath = '/realms/owned/protocol/openid-connect/certs';
    const target = mode.startsWith('jwks_') ? certsPath : mode.startsWith('health_') ? '/health/live' : discoveryPath;
    if (path === target && mode.endsWith('_redirect')) {
      response.writeHead(307, { location: `${origin}/${forbidden}` }); return response.end();
    }
    if (path === target && mode.endsWith('_oversized')) return json(response, { padding: forbidden.repeat(20000) });
    if (path === target && mode.endsWith('_malformed')) { response.writeHead(200, { 'content-type': 'application/json' }); return response.end(`{${forbidden}`); }
    if (path === target && mode.endsWith('_http')) return json(response, { error: forbidden }, 503);
    if (path === target && mode.endsWith('_transport')) return request.socket.destroy();
    if (path === target && mode.endsWith('_truncated')) {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '9000' });
      response.write('{'); return response.socket.end();
    }
    if (path === target && mode.endsWith('_slow_headers')) {
      const timer = setTimeout(() => { timers.delete(timer); if (!response.destroyed) json(response, { error: forbidden }); }, 5500);
      timers.add(timer); return;
    }
    if (path === target && mode.endsWith('_slow_body')) {
      response.writeHead(200, { 'content-type': 'application/json' }); response.write('{'); return;
    }
    if (path === discoveryPath) {
      const doc = { issuer, authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
        token_endpoint: `${issuer}/protocol/openid-connect/token`, jwks_uri: `${issuer}/protocol/openid-connect/certs`,
        end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
        id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] };
      if (mode === 'issuer_mismatch') doc.issuer = `${issuer}/${forbidden}`;
      if (mode === 'endpoint_foreign') doc.jwks_uri = `https://127.0.0.1:1/${forbidden}`;
      if (mode === 'endpoint_other_path') doc.jwks_uri = `${origin}/admin/${forbidden}`;
      if (mode === 'unsupported_metadata') doc.code_challenge_methods_supported = ['plain'];
      return json(response, doc);
    }
    if (path === certsPath) {
      let keys = [jwk];
      if (mode === 'jwks_empty') keys = [];
      if (mode === 'jwks_duplicate') keys = [jwk, jwk];
      if (mode === 'jwks_private') keys = [{ ...jwk, d: forbidden }];
      if (mode === 'jwks_invalid') keys = [{ ...jwk, n: forbidden }];
      if (mode === 'jwks_unsupported') keys = [{ kty: 'EC', kid: forbidden }];
      return json(response, { keys });
    }
    if (path === '/health/live' || path === '/health/ready') {
      const doc = { status: path.endsWith('/live') ? 'ok' : 'ready', version: 'a'.repeat(40) };
      if (mode === 'health_shape') doc.status = forbidden;
      if (mode === 'health_version_missing') delete doc.version;
      if (mode === 'version_mismatch' && path.endsWith('/ready')) doc.version = 'b'.repeat(40);
      return json(response, doc);
    }
    return json(response, { error: forbidden }, 404);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  origin = `https://127.0.0.1:${server.address().port}`; issuer = `${origin}/realms/owned`;
  const run = async ({ stdin = false, trusted = true, changes = {}, args = [], nativeStartupWarning = false } = {}) => {
    requests = [];
    const env = { ...process.env, OIDC_ISSUER: issuer, ACCESSLOBBY_API_URL: origin, CONSUMER_ORIGIN: origin,
      OIDC_CLIENT_ID: 'owned-consumer-reader', NODE_EXTRA_CA_CERTS: certPath, ...changes };
    if (!trusted) delete env.NODE_EXTRA_CA_CERTS;
    const child = spawn(process.execPath, stdin ? ['--input-type=module', '-', ...args] : [readerPath, ...args],
      { env, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', value => { stdout += value; }); child.stderr.on('data', value => { stderr += value; });
    if (stdin) child.stdin.end(source);
    const [code] = await once(child, 'exit');
    assert.doesNotMatch(stdout, new RegExp(forbidden));
    assert.equal(stdout.includes(origin), false); assert.equal(stdout.includes(issuer), false);
    assert.equal(stdout.includes(directory), false); assert.equal(stdout.includes(jwk.n), false);
    if (nativeStartupWarning) assert.equal(stderr.includes(forbidden), true, 'The fixture observes a native pre-start warning requiring private stderr custody');
    else assert.equal(stderr, '', 'The diagnostic itself must emit only its categorical JSON report');
    const result = JSON.parse(stdout);
    assert.equal(result.originalCallbackCause, 'UNKNOWN');
    assert.equal(result.authenticationExercised, false); assert.equal(result.installationChanged, false);
    assert.ok(result.requests === undefined || result.requests <= 4);
    for (const request of requests) {
      assert.equal(request.method, 'GET'); assert.equal(request.authorization, undefined); assert.equal(request.cookie, undefined);
      assert.ok([discoveryPath, certsPath, '/health/live', '/health/ready'].includes(request.path));
    }
    return { result, code };
  };
  const discoveryPath = '/realms/owned/.well-known/openid-configuration';
  const certsPath = '/realms/owned/protocol/openid-connect/certs';
  try {
    await t.test('trusted TLS positive and byte-identical stdin execution perform four public GETs', async () => {
      mode = 'positive';
      const file = await run(), stdin = await run({ stdin: true });
      assert.deepEqual(stdin, file); assert.equal(file.code, 0); assert.equal(file.result.passed, true);
      assert.equal(file.result.runtimeVersion, '24.24.0'); assert.equal(file.result.exactTestedRuntime, true);
      assert.equal(file.result.runtimeSecurityQualified, false); assert.equal(file.result.iamEngineVersion, 'NOT_OBSERVED');
      assert.equal(file.result.requests, 4); assert.equal(requests.length, 4);
    });
    for (const [value, stage, category] of [
      ['discovery_redirect', 'discovery', 'redirect_refused'], ['issuer_mismatch', 'discovery', 'issuer_mismatch'],
      ['endpoint_foreign', 'discovery', 'metadata_endpoint_mismatch'], ['endpoint_other_path', 'discovery', 'metadata_endpoint_mismatch'],
      ['unsupported_metadata', 'discovery', 'metadata_profile_unsupported'], ['discovery_malformed', 'discovery', 'json_shape_invalid'],
      ['discovery_oversized', 'discovery', 'response_too_large'], ['discovery_http', 'discovery', 'http_unavailable'],
      ['discovery_transport', 'discovery', 'transport_unavailable'], ['discovery_truncated', 'discovery', 'transport_unavailable'],
      ['jwks_redirect', 'jwks', 'redirect_refused'], ['jwks_malformed', 'jwks', 'json_shape_invalid'],
      ['jwks_oversized', 'jwks', 'response_too_large'], ['jwks_empty', 'jwks', 'jwks_shape_invalid'],
      ['jwks_duplicate', 'jwks', 'jwks_key_invalid'], ['jwks_private', 'jwks', 'jwks_private_material_refused'],
      ['jwks_invalid', 'jwks', 'jwks_key_invalid'], ['jwks_unsupported', 'jwks', 'jwks_supported_key_absent'],
      ['health_shape', 'api_live', 'health_shape_invalid'], ['health_version_missing', 'api_live', 'api_source_version_unconfirmed'],
      ['health_oversized', 'api_live', 'response_too_large'], ['version_mismatch', 'api_source', 'api_source_version_mismatch'],
    ]) await t.test(value, async () => {
      mode = value; const { result, code } = await run();
      assert.equal(code, 1); assert.equal(result.passed, false);
      assert.ok(result.checks.some(check => check.stage === stage && check.category === category && check.result === 'fail'));
      if (stage === 'discovery') assert.equal(requests.some(request => request.path === certsPath), false);
    });
    await t.test('untrusted certificate and disabled verification do not become connectivity success', async () => {
      mode = 'positive';
      const untrusted = await run({ trusted: false });
      assert.ok(untrusted.result.checks.some(check => check.category === 'tls_untrusted_or_invalid'));
      const disabled = await run({ changes: { NODE_TLS_REJECT_UNAUTHORIZED: '0' } });
      assert.equal(disabled.result.requests, 0); assert.equal(requests.length, 0);
      assert.equal(disabled.result.checks[0].category, 'tls_verification_disabled_or_unsupported');
    });
    await t.test('native pre-start trust warnings stay outside the safe JSON report', async () => {
      mode = 'positive';
      const { result, code } = await run({ changes: { NODE_EXTRA_CA_CERTS: join(directory, `${forbidden}.pem`) }, nativeStartupWarning: true });
      assert.equal(code, 1); assert.equal(result.passed, false);
      assert.ok(result.checks.some(check => check.category === 'tls_untrusted_or_invalid'));
    });
    await t.test('transport code categorization never uses exception messages or invents a DNS cause from timeout', async () => {
      const { transportCategory } = await import('../inspect-runtime.mjs');
      const signal = new AbortController();
      const error = code => new Error(forbidden, { cause: Object.assign(new Error(forbidden), { code }) });
      assert.equal(transportCategory(error('ENOTFOUND'), signal.signal), 'dns_unavailable');
      assert.equal(transportCategory(error('CERT_HAS_EXPIRED'), signal.signal), 'tls_untrusted_or_invalid');
      assert.equal(transportCategory(error('ECONNREFUSED'), signal.signal), 'transport_unavailable');
      signal.abort();
      assert.equal(transportCategory(error('ENOTFOUND'), signal.signal), 'deadline_exceeded');
    });
    await t.test('unsupported runtime guard records observed version without issuing requests', async () => {
      const { inspectRuntime } = await import('../inspect-runtime.mjs');
      const descriptor = Object.getOwnPropertyDescriptor(process.versions, 'node');
      try {
        Object.defineProperty(process.versions, 'node', { value: '22.15.0', configurable: true });
        const result = await inspectRuntime({});
        assert.equal(result.runtimeVersion, '22.15.0'); assert.equal(result.exactTestedRuntime, false);
        assert.equal(result.checks[0].category, 'node_version_unsupported'); assert.equal(result.requests, 0);
      } finally { Object.defineProperty(process.versions, 'node', descriptor); }
    });
    await t.test('arguments and credential-bearing or ambiguous configuration refuse before any GET', async () => {
      for (const options of [{ args: ['https://unapproved.invalid/'] },
        { changes: { OIDC_ISSUER: `${origin}/realms/owned/../owned` } },
        { changes: { ACCESSLOBBY_API_URL: `https://private:${forbidden}@127.0.0.1/` } },
        { changes: { OIDC_ISSUER: `${issuer}?private=${forbidden}` } },
        { changes: { CONSUMER_ORIGIN: `${origin}/private` } }]) {
        const { result, code } = await run(options); assert.equal(code, 1); assert.equal(result.passed, false);
        assert.equal(requests.length, 0);
      }
    });
    for (const value of ['discovery_slow_headers', 'discovery_slow_body']) await t.test(value, async () => {
      mode = value; const started = performance.now(); const { result } = await run();
      assert.ok(performance.now() - started < 6500, 'Headers and body share the actual five-second request budget');
      assert.equal(result.checks[0].category, 'deadline_exceeded');
      for (const timer of timers) clearTimeout(timer); timers.clear();
    });
  } finally {
    for (const timer of timers) clearTimeout(timer);
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
