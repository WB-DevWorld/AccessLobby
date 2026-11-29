import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import https from 'node:https';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createConnectProxy, parseOrigin } from './connect-proxy.mjs';
import { loopbackHttpsGet } from './loopback-https.mjs';
import { canonicalCapabilities, nginxProcessIdentity } from './runtime-assertions.mjs';
import { errorCategory, browserFailureEvidence, logCategories, startupFailureEvidence, commandFailureEvidence, disposableConfigDiagnostic } from './diagnostics.mjs';

test('unsafe origins, browser port substitution and unsafe target ports are refused', async () => {
  for (const value of ['http://iam.example.test', 'https://name:password@iam.example.test', 'https://iam.example.test/admin', 'https://iam.example.test?code=x', 'https://127.0.0.1', 'https://iam.example.test:80', 'https://iam.example.test:443']) assert.throws(() => parseOrigin(value));
  assert.equal(parseOrigin('https://iam.example.test').authority, 'iam.example.test:443');
  await assert.rejects(createConnectProxy({ canonicalOrigin: 'https://iam.example.test', tunnelPort: 80 }));
});

function request(port, text) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
    let response = '';
    socket.setTimeout(5000, () => socket.destroy(new Error('request_timeout')));
    socket.on('error', reject);
    socket.on('data', data => { response += data; if (response.includes('\r\n\r\n')) { socket.destroy(); resolve(response.split('\r\n')[0]); } });
  });
}

test('only exact canonical CONNECT authority reaches loopback upstream', async () => {
  let received = 0;
  const upstream = net.createServer(socket => { received++; socket.end(); });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const proxy = await createConnectProxy({ canonicalOrigin: 'https://iam.example.test', tunnelPort: upstream.address().port });
  try {
    for (const authority of ['other.example.test:443', 'iam.example.test:8443', 'user@iam.example.test:443', 'iam.example.test:443/anything', '127.0.0.1:443']) {
      assert.match(await request(proxy.port, `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`), /403/);
    }
    assert.match(await request(proxy.port, 'GET http://iam.example.test/ HTTP/1.1\r\nHost: iam.example.test\r\nConnection: close\r\n\r\n'), /405/);
    assert.equal(received, 0);
    assert.match(await request(proxy.port, 'CONNECT iam.example.test:443 HTTP/1.1\r\nHost: iam.example.test:443\r\n\r\n'), /200/);
    assert.equal(received, 1);
  } finally { await proxy.close(); await new Promise(resolve => upstream.close(resolve)); }
});

test('raw CONNECT preserves genuine TLS verification and rejects untrusted/wrong-name certificates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-private-tls-unit-'));
  let server, proxy;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', join(dir, 'key'), '-out', join(dir, 'cert'), '-subj', '/CN=iam.example.test', '-addext', 'subjectAltName=DNS:iam.example.test'], { stdio: 'ignore' });
    const cert = await readFile(join(dir, 'cert'));
    server = tls.createServer({ key: await readFile(join(dir, 'key')), cert }, socket => socket.end('trusted'));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    proxy = await createConnectProxy({ canonicalOrigin: 'https://iam.example.test', tunnelPort: server.address().port });
    const connect = (servername, ca) => new Promise((resolve, reject) => {
      const raw = net.connect(proxy.port, '127.0.0.1', () => raw.write('CONNECT iam.example.test:443 HTTP/1.1\r\nHost: iam.example.test:443\r\n\r\n'));
      raw.once('error', reject);
      raw.once('data', data => {
        assert.match(data.toString(), /200 Connection Established/);
        const secure = tls.connect({ socket: raw, servername, ...(ca ? { ca } : {}) });
        secure.setTimeout(5000, () => secure.destroy(new Error('tls_timeout')));
        secure.once('error', reject);
        secure.once('secureConnect', () => { const authorized = secure.authorized; secure.destroy(); resolve(authorized); });
      });
    });
    assert.equal(await connect('iam.example.test', cert), true);
    await assert.rejects(connect('iam.example.test'), error => error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT');
    await assert.rejects(connect('wrong.example.test', cert), error => error.code === 'ERR_TLS_CERT_ALTNAME_INVALID');
  } finally {
    if (proxy) await proxy.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('native loopback probe preserves canonical Host/SNI and genuine CA checks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-private-probe-unit-'));
  let server;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', join(dir, 'key'), '-out', join(dir, 'cert'), '-subj', '/CN=iam.example.test', '-addext', 'subjectAltName=DNS:iam.example.test'], { stdio: 'ignore' });
    const cert = await readFile(join(dir, 'cert'));
    let host, sni;
    server = https.createServer({ key: await readFile(join(dir, 'key')), cert }, (req, res) => {
      host = req.headers.host; sni = req.socket.servername;
      res.writeHead(200); res.end(req.url === '/oversize' ? 'x'.repeat(262145) : 'ready');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const probe = { canonicalOrigin: 'https://iam.example.test:8443', tunnelPort: server.address().port, path: '/admin/master/console/' };
    assert.deepEqual(await loopbackHttpsGet({ ...probe, ca: cert }), { status: 200, authorized: true });
    assert.equal(host, 'iam.example.test:8443');
    assert.equal(sni, 'iam.example.test');
    assert.deepEqual(await loopbackHttpsGet({ ...probe, ca: cert, collectBody: true }), { status: 200, authorized: true, body: 'ready' });
    await assert.rejects(loopbackHttpsGet({ ...probe, ca: cert, path: '/oversize', collectBody: true }));
    await assert.rejects(loopbackHttpsGet(probe), error => error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT');
    await assert.rejects(loopbackHttpsGet({ ...probe, canonicalOrigin: 'https://wrong.example.test:8443', ca: cert }), error => error.code === 'ERR_TLS_CERT_ALTNAME_INVALID');
    await assert.rejects(loopbackHttpsGet({ ...probe, ca: cert, path: '/admin?code=secret' }));
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('failure evidence retains categories and never exception/log contents', () => {
  const secret = 'PRIVATE_PASSWORD_CANARY_DO_NOT_PUBLISH';
  const categories = logCategories(`FATAL: password authentication failed ${secret}\n[emerg] cannot load certificate ${secret}`);
  assert.equal(categories.databaseAuthenticationFailed, true);
  assert.equal(categories.serverStartupFailed, true);
  assert.equal(categories.tlsConfigurationFailed, true);
  assert.equal(JSON.stringify(categories).includes(secret), false);
  assert.equal(errorCategory({ code: 'ECONNREFUSED', message: secret }), 'econnrefused');
  assert.equal(errorCategory({ code: secret, category: secret, message: secret }), 'assertion_or_prerequisite_failed');
});


test('browser failures retain fixed categories without authenticated request or launch details', () => {
  const privateValue = 'PRIVATE_BROWSER_DIAGNOSTIC_CANARY';
  const privateUrl = 'https://iam.example.test/callback?code=' + privateValue + '&state=' + privateValue;
  const detail = privateUrl + '\nCookie: ' + privateValue + '\nPassword: ' + privateValue + '\n/home/private/' + privateValue;
  const timeout = new Error('locator.waitFor: Timeout60000ms exceeded\n' + detail);
  timeout.name = 'TimeoutError';
  const categories = [errorCategory(timeout)];
  assert.equal(categories[0], 'playwright_timeout');
  for (const [marker, expected] of [
    ['ERR_ABORTED', 'browser_aborted'],
    ['ERR_NETWORK_CHANGED', 'browser_network_changed'],
    ['ERR_EMPTY_RESPONSE', 'browser_empty_response'],
    ['ERR_NO_SUPPORTED_PROXIES', 'browser_no_supported_proxies'],
    ['ERR_BLOCKED_BY_CLIENT', 'browser_blocked_by_client'],
    ['ERR_BLOCKED_BY_RESPONSE', 'browser_blocked_by_response'],
    ['ERR_INVALID_URL', 'browser_invalid_url'],
    ['ERR_INVALID_ARGUMENT', 'browser_invalid_argument'],
    ['ERR_FAILED', 'browser_failed'],
    ['ERR_HTTP_RESPONSE_CODE_FAILURE', 'browser_http_response_code_failure'],
    ['ERR_CERT_AUTHORITY_INVALID', 'browser_certificate_authority_invalid'],
    ['ERR_CERT_COMMON_NAME_INVALID', 'browser_certificate_name_invalid'],
    ['ERR_CERT_DATE_INVALID', 'browser_certificate_date_invalid'],
    ['ERR_CERT_INVALID', 'browser_certificate_invalid'],
    ['ERR_SSL_PROTOCOL_ERROR', 'browser_tls_protocol_error'],
    ['ERR_SSL_VERSION_OR_CIPHER_MISMATCH', 'browser_tls_version_or_cipher_mismatch'],
    ['ERR_PROXY_CONNECTION_FAILED', 'browser_proxy_connection_failed'],
    ['ERR_TUNNEL_CONNECTION_FAILED', 'browser_tunnel_connection_failed'],
    ['ERR_CONNECTION_REFUSED', 'browser_connection_refused'],
    ['ERR_CONNECTION_RESET', 'browser_connection_reset'],
    ['ERR_CONNECTION_CLOSED', 'browser_connection_closed'],
    ['ERR_CONNECTION_TIMED_OUT', 'browser_connection_timed_out'],
    ['ERR_TIMED_OUT', 'browser_timed_out'],
    ['ERR_NAME_NOT_RESOLVED', 'browser_name_not_resolved'],
    ['ERR_INTERNET_DISCONNECTED', 'browser_internet_disconnected'],
  ]) {
    const category = errorCategory(new Error('page.goto: net::' + marker + ' at ' + detail));
    categories.push(category);
    assert.equal(category, expected);
  }
  const serialized = JSON.stringify(categories);
  for (const forbidden of [privateValue, privateUrl, 'code=', 'state=', 'Cookie:', 'Password:', '/home/private/', 'iam.example.test']) {
    assert.equal(serialized.includes(forbidden), false);
  }
});

test('browser diagnostics refuse unknown or unbounded markers and preserve existing categories', () => {
  const privateValue = 'PRIVATE_BROWSER_DIAGNOSTIC_CANARY';
  for (const error of [
    { name: privateValue, message: 'net::ERR_' + privateValue },
    { name: 'TimeoutError' + privateValue, message: privateValue },
    { message: 'ERR_CERT_AUTHORITY_INVALID ' + privateValue },
    { message: 'x'.repeat(8192) + 'net::ERR_CERT_AUTHORITY_INVALID' },
    { message: 'net::ERR_UNRECOGNIZED at ' + privateValue + ' net::ERR_CERT_AUTHORITY_INVALID' },
    { message: { toString: () => 'net::ERR_CERT_AUTHORITY_INVALID ' + privateValue } },
  ]) assert.equal(errorCategory(error), 'assertion_or_prerequisite_failed');
  assert.equal(errorCategory({ code: 'ERR_ASSERTION', name: 'TimeoutError', message: privateValue }), 'assertion_failed');
  assert.equal(errorCategory({ code: 'ECONNREFUSED', message: 'net::ERR_CERT_AUTHORITY_INVALID ' + privateValue }), 'econnrefused');
  assert.equal(errorCategory({ category: 'command_timeout', message: privateValue }), 'command_timeout');
});


test('browser failure evidence exposes only fixed labels and booleans for known and unknown failures', () => {
  const privateValue = 'PRIVATE_BROWSER_FAILURE_CANARY';
  const privateDetail = 'https://iam.example.test/callback?code=' + privateValue + '\nCookie: ' + privateValue + '\n/home/private/' + privateValue;
  const known = browserFailureEvidence(new Error('page.goto: net::ERR_ABORTED at ' + privateDetail));
  assert.deepEqual(known, { name: 'Error', hasNetworkMarker: true, networkCategory: 'browser_aborted',
    interruptedNavigation: false, targetClosed: false, frameDetached: false, pageCrashed: false });
  const unknown = browserFailureEvidence({ name: privateValue, message: 'net::ERR_' + privateValue + '_123 at ' + privateDetail });
  assert.deepEqual(unknown, { name: 'unclassified', hasNetworkMarker: true, networkCategory: 'unknown',
    interruptedNavigation: false, targetClosed: false, frameDetached: false, pageCrashed: false });
  const serialized = JSON.stringify([known, unknown]);
  for (const forbidden of [privateValue, 'ERR_ABORTED', 'ERR_' + privateValue, 'code=', 'Cookie:', '/home/private/', 'iam.example.test']) {
    assert.equal(serialized.includes(forbidden), false);
  }
  for (const error of [
    { message: 'x'.repeat(8192) + 'net::ERR_ABORTED Page crashed' },
    { message: { toString: () => 'net::ERR_ABORTED Page crashed' } },
  ]) {
    const evidence = browserFailureEvidence(error);
    assert.equal(evidence.hasNetworkMarker, false);
    assert.equal(evidence.networkCategory, 'none');
    assert.equal(evidence.pageCrashed, false);
  }
});

test('browser failure snapshot distinguishes interruption and detachment evidence before cleanup', () => {
  const privateValue = 'PRIVATE_BROWSER_FAILURE_CANARY';
  const cases = [
    ['Navigation to "' + privateValue + '" is interrupted by another navigation to "' + privateValue + '"', 'interruptedNavigation'],
    ['Target page, context or browser has been closed ' + privateValue, 'targetClosed'],
    ['page.goto: Navigating frame was detached ' + privateValue, 'frameDetached'],
    ['page.goto: Frame was detached ' + privateValue, 'frameDetached'],
    ['Page crashed ' + privateValue, 'pageCrashed'],
  ];
  for (const [message, key] of cases) {
    const error = new Error(message);
    const captured = browserFailureEvidence(error);
    assert.equal(captured[key], true);
    error.message = 'Target page, context or browser has been closed';
    assert.equal(captured.targetClosed, key === 'targetClosed');
    assert.equal(JSON.stringify(captured).includes(privateValue), false);
  }
  const advisory = browserFailureEvidence(new Error('page.goto: net::ERR_ABORTED; maybe frame was detached?'));
  assert.equal(advisory.networkCategory, 'browser_aborted');
  assert.equal(advisory.frameDetached, false);
  assert.equal(browserFailureEvidence({ name: 'TargetClosedError' }).targetClosed, true);
  assert.equal(browserFailureEvidence({ name: 'TimeoutError' }).name, 'TimeoutError');
});


test('browser failure name is a single validated snapshot even when a getter changes', () => {
  const privateValue = 'PRIVATE_BROWSER_NAME_CANARY';
  const results = [];
  for (const later of [privateValue, { privateValue }]) {
    let reads = 0;
    const error = { get name() { return ++reads === 1 ? 'Error' : later; }, message: '' };
    const evidence = browserFailureEvidence(error);
    assert.equal(reads, 1);
    assert.equal(evidence.name, 'Error');
    results.push(evidence);
  }
  let coercions = 0;
  const nonprimitive = { toString() { coercions++; return 'Error'; }, toJSON() { coercions++; return privateValue; } };
  const evidence = browserFailureEvidence({ name: nonprimitive, message: '' });
  assert.equal(evidence.name, 'unclassified');
  results.push(evidence);
  assert.equal(JSON.stringify(results).includes(privateValue), false);
  assert.equal(coercions, 0);
});

test('exact Keycloak26.7.4 import mismatch retains a precise safe cause', () => {
  const secret = 'PRIVATE_PASSWORD_CANARY_DO_NOT_PUBLISH';
  const log = `ERROR: Failed to start server in (production) mode\nERROR: File name / realm name mismatch. fixture-realm.json, contains realm ${secret}. File name should be ${secret}-realm.json\njava.lang.IllegalStateException: ${secret} /private/path?code=${secret}\nKC-SERVICES0050`;
  const summary = startupFailureEvidence(log);
  assert.equal(logCategories(log).realmFileNameMismatch, true);
  assert.equal(logCategories(log).realmImportFailed, true);
  assert.deepEqual(summary, { exceptionClasses: ['java.lang.IllegalStateException'], knownCauses: ['realm_filename_mismatch'], serverErrorCodes: ['KC-SERVICES0050'] });
  for (const forbidden of [secret, '/private/path', 'fixture-realm.json', '?code=']) assert.equal(JSON.stringify(summary).includes(forbidden), false);
});

test('removed NGINX one-off command retains exact safe file/permission cause', () => {
  const secret = 'PRIVATE_KEY_PATH_AND_PASSWORD_CANARY';
  const summary = commandFailureEvidence({ code: 1, stdout: `${secret}\n`,
    stderr: `nginx: [alert] could not open error log file: open() "/var/log/nginx/error.log" failed (13: Permission denied)\nnginx: [emerg] open() "/dev/stderr" failed (13: Permission denied)\nnginx: configuration file /etc/nginx/nginx.conf test failed\n${secret}` });
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.logCategories.permissionDenied, true);
  assert.equal(summary.nginx.stderrReopenFailed, true);
  assert.equal(summary.nginx.defaultLogOpenFailed, true);
  assert.equal(summary.nginx.configurationTestFailed, true);
  for (const forbidden of [secret, '/dev/stderr', '/var/log/nginx/error.log', '/etc/nginx/nginx.conf']) assert.equal(JSON.stringify(summary).includes(forbidden), false);
  const tmp = commandFailureEvidence({ code: 1, stderr: `mkdir() "/tmp/client_body" failed (13: Permission denied) ${secret}` });
  assert.equal(tmp.nginx.tempPathOperationFailed, true);
  assert.equal(tmp.nginx.stderrReopenFailed, false);
  const tls = commandFailureEvidence({ code: 1, stderr: `cannot load certificate key "/protected/${secret}": Permission denied` });
  assert.equal(tls.nginx.tlsKeyLoadFailed, true);
  assert.equal(JSON.stringify(tls).includes(secret), false);
});

test('disposable CLI diagnostic identifies TTY/runtime failures and strips private values', () => {
  const privateValue = 'smtp_generated_password_canary_512';
  const hostPath = '/tmp/al-private-private123/package-nonroot/compose.json';
  // Generated shape only: random bytes are not a signature or credential.
  const syntheticSegments = [Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ sub: 'synthetic-redaction-fixture' })).toString('base64url'), randomBytes(32).toString('base64url')];
  const syntheticToken = syntheticSegments.join('.');
  const error = { code: 1, stderr: `the input device is not a TTY\nError response from daemon: OCI runtime create failed: executable file not found in $PATH\nopen ${hostPath}: permission denied\nhttps://iam.example.test/admin/?code=unsafe\nDATABASE_URL=postgres://user:pass@db.example.test/private\n${privateValue}\nAccessToken=${syntheticToken}\n--service sha256:${'a'.repeat(64)}` };
  const summary = commandFailureEvidence(error);
  assert.equal(summary.cli.ttyUnavailable, true);
  assert.equal(summary.cli.runtimeCreateFailed, true);
  assert.equal(summary.cli.executableMissing, true);
  const diagnostic = disposableConfigDiagnostic(error, [privateValue, '/tmp/al-private-private123', 'private123']);
  assert.equal(diagnostic[0], 'the input device is not a TTY');
  assert.ok(diagnostic.some(line => line.includes('executable file not found')));
  const text = JSON.stringify(diagnostic);
  for (const forbidden of [hostPath, 'iam.example.test', 'code=unsafe', privateValue, 'postgres://', 'user:pass', syntheticToken, ...syntheticSegments, 'a'.repeat(64), 'private123']) assert.equal(text.includes(forbidden), false);
  assert.ok(diagnostic.length <= 12 && diagnostic.every(line => line.length <= 240));
});

test('Docker local log-driver rejection is distinguished from NGINX configuration', () => {
  const summary = commandFailureEvidence({ code: 1, stderr: 'Error response from daemon: failed to create task for container: failed to initialize logging driver: compression cannot be enabled when max file count is 1' });
  assert.equal(summary.cli.loggingDriverInitializationFailed, true);
  assert.equal(summary.cli.loggingCompressionRetentionInvalid, true);
  assert.equal(summary.nginx.configurationTestFailed, false);
  assert.equal(summary.nginx.configurationTestSuccessful, false);
});

test('Docker capability CAP_ spelling preserves the exact limited set', () => {
  const expected = ['SETGID', 'SETUID'];
  for (const values of [['SETUID', 'SETGID'], ['CAP_SETUID', 'CAP_SETGID'], ['SETUID', 'CAP_SETGID']]) assert.deepEqual(canonicalCapabilities(values), expected);
  assert.deepEqual(canonicalCapabilities([]), []);
  assert.notDeepEqual(canonicalCapabilities(['CAP_SETUID', 'CAP_SETGID', 'CAP_SYS_ADMIN']), expected);
  assert.notDeepEqual(canonicalCapabilities(['CAP_SETUID', 'CAP_SETGID', 'CAP_SETGID']), expected);
  assert.notDeepEqual(canonicalCapabilities(['CAP_CAP_SETUID', 'CAP_SETGID']), expected);
  for (const malformed of [null, 'CAP_SETUID', ['setuid'], [' CAP_SETUID'], ['CAP_SETUID '], [42]]) assert.throws(() => canonicalCapabilities(malformed));
});

test('container proc status proves root master and only direct UID101 NGINX workers', () => {
  const master = 'nginx\t1\t0\t0\t0\t0\t0';
  const worker = 'nginx\t7\t1\t101\t101\t101\t101';
  assert.deepEqual(nginxProcessIdentity(`${master}\n${worker}\n`), {
    validRecords: true, masterRoot: true, workerCount: 1, workersDirectChildren: true, workersUnprivileged: true, passed: true });
  for (const value of [master, worker, `${master}\nnginx\t7\t1\t101\t0\t101\t101`, `${master}\nnginx\t7\t2\t101\t101\t101\t101`,
    `nginx\t1\t0\t101\t0\t0\t0\n${worker}`, `${master}\n${worker}\n${worker}`, `${master}\nnginx\t8\t1\t1001\t1001\t1001\t1001`,
    `${master}\nsh\t8\t1\t101\t101\t101\t101`, `${master}\nnginx\t8\t1\t101\t101`, `${master}\nnginx\t8\t1\t101\t101\t101\tsecret`, '', 'x'.repeat(8193)]) {
    assert.equal(nginxProcessIdentity(value).passed, false);
  }
  assert.equal(JSON.stringify(nginxProcessIdentity(`${master}\n${worker}`)).includes('nginx\t'), false);
});
