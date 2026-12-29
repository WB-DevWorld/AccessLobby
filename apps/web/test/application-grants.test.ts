import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { applicationGrantsContract, applicationGrantsHref, grantExpiry, handleApplicationGrantAction, parseApplicationGrants,
  applicationGrantsCsvFilename, applicationGrantsCsvHeader, applicationGrantsExportHref, handleApplicationGrantsExport, validApplicationGrantsCsv } from '../lib/application-grants';
import { applicationLifecycleContract } from '../lib/application-lifecycle';
const notSaved = (base: string, page: string) => `${base}/?${new URLSearchParams({ notice: 'action_not_saved', returnTo: page })}`;

const origin = 'https://accesslobby.example.test';
const applicationId = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const personId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187';
const ownerId = '65a241a1-c81b-47ea-af18-20e4a434d2f8';
const future = '2099-01-01T18:30:00Z';
const canonicalFuture = '2099-01-01T18:30:00.000Z';
const application = { id: applicationId, clientId: 'restricted-example', name: 'Restricted example',
  status: 'active', trustClass: 'first_party', admission: 'grant_required' };
const active = { personId, personStatus: 'active', status: 'active', grantedAt: '2026-11-28T12:00:00.000Z',
  grantedByPersonId: ownerId, expiresAt: null, revokedAt: null, expired: false };
const envelope = (grants: unknown[] = [active], nextCursor: string | null = null) => ({ contract: applicationGrantsContract, application, grants, nextCursor });
const fields = { intent: 'grant', applicationId, personId, grantView: 'detail', expiresAt: future };
function request(value: URLSearchParams | string = new URLSearchParams(fields), from = origin, contentType = 'application/x-www-form-urlencoded') {
  return new Request(`${origin}/apps/action`, { method: 'POST', headers: { origin: from, 'content-type': contentType }, body: value });
}
function success(intent = 'grant', expiry: string | null = canonicalFuture) {
  return Response.json({ applicationId, personId, status: intent === 'grant' ? 'active' : 'revoked', ...(intent === 'grant' ? { expiresAt: expiry } : {}) });
}

test('grant expiry requires a real future UTC calendar instant, supports no expiry and imposes no artificial year cap', () => {
  const now = Date.UTC(2026, 10, 28, 12);
  assert.equal(grantExpiry(undefined, now), undefined);
  assert.equal(grantExpiry('', now), undefined);
  assert.equal(grantExpiry('2027-01-01T18:30:00Z', now), '2027-01-01T18:30:00.000Z');
  assert.equal(grantExpiry('2028-02-29T18:30:00.125Z', now), '2028-02-29T18:30:00.125Z');
  assert.equal(grantExpiry('9999-12-31T23:59:59Z', now), '9999-12-31T23:59:59.000Z');
  for (const expiry of [null, [], 0, '2027-02-30T18:30:00Z', '2027-02-29T18:30:00Z', '2027-01-01T24:00:00Z',
    '2027-01-01T18:30:60Z', '2027-01-01T18:30:00+00:00', '2027-01-01T18:30:00', '2027-01-01T18:30:00.123456Z',
    '2026-11-28T12:00:00Z', '2026-11-28T11:59:59Z', ' ', 'tomorrow']) assert.equal(grantExpiry(expiry, now), false);
});

test('grant DTOs retain stored status separately from expiry/person status and strip undeclared private fields', () => {
  const expired = { ...active, expiresAt: '2026-11-27T12:00:00.000Z', expired: true, personStatus: 'suspended',
    subject: 'never-display-provider-subject', accessToken: 'never-display-token', sessionId: 'never-display-sid' };
  const parsed = parseApplicationGrants({ ...envelope([expired]), application: { ...application, secret: 'never-display-secret' } }, applicationId);
  assert.ok(parsed); assert.equal(parsed.grants[0]?.status, 'active'); assert.equal(parsed.grants[0]?.expired, true);
  assert.equal(parsed.grants[0]?.personStatus, 'suspended'); assert.equal(JSON.stringify(parsed).includes('never-display'), false);
  assert.deepEqual(Object.keys(parsed.grants[0]!).sort(), ['expired', 'expiresAt', 'grantedAt', 'grantedByPersonId', 'name', 'personId', 'personStatus', 'revokedAt', 'signedIn', 'status']);
  assert.equal(parsed.grants[0]?.name, null, 'an answer without a name shows none');
  assert.equal(parseApplicationGrants(envelope([{ ...active, name: 'Ama Mensah', signedIn: true }]), applicationId)?.grants[0]?.name, 'Ama Mensah');
  assert.equal(parseApplicationGrants(envelope([{ ...active, name: 'Ama\u202eMensah' }]), applicationId), null);
  assert.ok(parseApplicationGrants(envelope([{ ...active, status: 'revoked', revokedAt: '2026-11-28T12:10:00Z' }]), applicationId));
  const historical = parseApplicationGrants(envelope([{ ...active, status: 'revoked', revokedAt: null }]), applicationId);
  assert.equal(historical?.grants[0]?.status, 'revoked'); assert.equal(historical?.grants[0]?.revokedAt, null);
  for (const replacement of [{ expired: true }, { status: 'owner' }, { status: 'revoked', expiresAt: '2026-11-27T12:00:00Z', expired: true },
    { personStatus: 'administrator' }, { grantedAt: '2027-02-30T12:00:00Z' }, { grantedByPersonId: 'raw-provider-subject' }]) {
    assert.equal(parseApplicationGrants(envelope([{ ...active, ...replacement }]), applicationId), null);
  }
  for (const app of [{ ...application, id: ownerId }, { ...application, status: 'suspended' },
    { ...application, trustClass: 'external' }, { ...application, admission: 'authenticated_open' }]) {
    assert.equal(parseApplicationGrants({ ...envelope(), application: app }, applicationId), null);
  }
  assert.equal(parseApplicationGrants({ ...envelope(), contract: 'foreign-contract' }, applicationId), null);
});

test('grant results are bounded and pagination links bind only the selected app and valid opaque person IDs', () => {
  const grants = Array.from({ length: 25 }, (_, index) => ({ ...active, personId: `11111111-0000-4000-8000-${String(index).padStart(12, '0')}` }));
  const last = grants.at(-1)!.personId;
  assert.equal(parseApplicationGrants(envelope(grants, last), applicationId)?.nextCursor, last);
  assert.equal(parseApplicationGrants(envelope([...grants, { ...active, personId: ownerId }]), applicationId), null);
  assert.equal(parseApplicationGrants(envelope([active, active]), applicationId), null);
  assert.equal(parseApplicationGrants(envelope([active], personId), applicationId), null);
  assert.equal(parseApplicationGrants(envelope(grants, personId), applicationId), null);
  const href = applicationGrantsHref(applicationId.toUpperCase(), personId.toUpperCase(), ownerId.toUpperCase());
  assert.equal(href, `/apps/manage/${applicationId}/grants?after=${personId}&personId=${ownerId}`);
  assert.equal(applicationGrantsHref(applicationId), `/apps/manage/${applicationId}/grants`);
  for (const [app, after, person] of [['../../realm', undefined, undefined], [applicationId, 'raw-sid', undefined],
    [applicationId, undefined, 'https://evil.example'], [applicationId, [personId], undefined]]) {
    assert.equal(applicationGrantsHref(app, after, person), null);
  }
});

test('native grant/revoke actions deny CSRF and signed-out or unavailable sessions before any write', async () => {
  let reads = 0, writes = 0;
  const dependencies = { hasSession: async () => { reads++; return true; }, api: async () => { writes++; return success(); } };
  assert.equal((await handleApplicationGrantAction(request(undefined, 'https://evil.example'), origin, dependencies)).status, 403);
  assert.equal(reads, 0); assert.equal(writes, 0);
  assert.equal((await handleApplicationGrantAction(new Request(`${origin}/apps/action`), origin, dependencies)).status, 405);
  assert.equal(reads, 0);
  const signedOut = await handleApplicationGrantAction(request(), origin, { ...dependencies, hasSession: async () => false });
  assert.equal(signedOut.status, 303); assert.equal(signedOut.headers.get('location'), notSaved(origin, `/apps/manage/${applicationId}`));
  assert.match(signedOut.headers.get('cache-control')!, /private, no-store/);
  const unavailable = await handleApplicationGrantAction(request(), origin, { ...dependencies, hasSession: async () => { throw new Error('private-store-details'); } });
  assert.equal(unavailable.status, 503); assert.equal(writes, 0);
});

test('grant forms reject duplicate fields, claimed authority, unsafe paths and oversized/malformed native bodies', async () => {
  let writes = 0;
  const dependencies = { hasSession: async () => true, api: async () => { writes++; return success(); } };
  const duplicate = new URLSearchParams(fields); duplicate.append('personId', ownerId);
  for (const body of [duplicate, new URLSearchParams({ ...fields, ownerPersonId: ownerId }), new URLSearchParams({ ...fields, role: 'administrator' }),
    new URLSearchParams({ ...fields, returnTo: 'https://evil.example' }), new URLSearchParams({ ...fields, applicationId: '../../realm' }),
    new URLSearchParams({ ...fields, personId: 'provider-subject' }), new URLSearchParams({ ...fields, grantView: 'https://evil.example' }), 'x'.repeat(32769)]) {
    assert.equal((await handleApplicationGrantAction(request(body), origin, dependencies)).status, 400);
  }
  assert.equal((await handleApplicationGrantAction(request(JSON.stringify(fields), origin, 'application/json'), origin, dependencies)).status, 400);
  const invalidExpiry = await handleApplicationGrantAction(request(new URLSearchParams({ ...fields, expiresAt: '2099-02-30T18:30:00Z' })), origin, dependencies);
  assert.equal(invalidExpiry.headers.get('location'), `${origin}/apps/manage/${applicationId}/grants?notice=invalid_expiry`);
  assert.equal(writes, 0);
});

test('future and indefinite grants forward exact UTC intent; revocation uses only its fixed person-bound DELETE path', async () => {
  const calls: Array<{ path: string; init: unknown }> = [];
  const commands: Array<Record<string, string>> = [fields, { ...fields, expiresAt: '' }, { intent: 'revoke', applicationId, personId, grantView: 'detail' }];
  for (const command of commands) {
    const result = await handleApplicationGrantAction(request(new URLSearchParams({ ...command, applicationId: applicationId.toUpperCase(), personId: personId.toUpperCase() })), origin, {
      hasSession: async () => true,
      api: async (path, init) => { calls.push({ path, init }); return success(command.intent, command.intent === 'grant' && command.expiresAt ? canonicalFuture : null); },
    });
    assert.equal(result.status, 303);
    assert.equal(result.headers.get('location'), `${origin}/apps/manage/${applicationId}/grants?notice=${command.intent === 'grant' ? 'granted' : 'revoked'}`);
    assert.match(result.headers.get('cache-control')!, /private, no-store/);
  }
  assert.deepEqual(calls, [
    { path: `/v1/applications/${applicationId}/grants`, init: { method: 'POST', body: { personId, expiresAt: canonicalFuture } } },
    { path: `/v1/applications/${applicationId}/grants`, init: { method: 'POST', body: { personId } } },
    { path: `/v1/applications/${applicationId}/grants/${personId}`, init: { method: 'DELETE' } },
  ]);
});

test('expired authority, mismatched replies and uncertain writes cannot claim grant/revoke success or reflect private errors', async () => {
  for (const upstream of [Response.json({ applicationId: ownerId, personId, status: 'active', expiresAt: canonicalFuture }),
    Response.json({ applicationId, personId: ownerId, status: 'active', expiresAt: canonicalFuture }),
    Response.json({ applicationId, personId, status: 'revoked', expiresAt: canonicalFuture }),
    Response.json({ applicationId, personId, status: 'active', expiresAt: null }),
    Response.json({ error: 'private-provider-subject' }, { status: 503 }), new Response('not-json', { status: 200 })]) {
    const response = await handleApplicationGrantAction(request(), origin, { hasSession: async () => true, api: async () => upstream });
    assert.equal(response.headers.get('location'), `${origin}/apps/manage/${applicationId}/grants?notice=identity_unavailable`);
  }
  const denied = await handleApplicationGrantAction(request(), origin, { hasSession: async () => true, api: async () => new Response(null, { status: 403 }) });
  assert.equal(denied.status, 403);
  const expired = await handleApplicationGrantAction(request(), origin, { hasSession: async () => true, api: async () => new Response(null, { status: 401 }) });
  assert.equal(expired.headers.get('location'), notSaved(origin, `/apps/manage/${applicationId}`));
  const outage = await handleApplicationGrantAction(request(), origin, { hasSession: async () => true, api: async () => { throw new Error('private transport'); } });
  assert.equal(outage.headers.get('location'), `${origin}/apps/manage/${applicationId}/grants?notice=identity_unavailable`);
  const unknownRevoke = await handleApplicationGrantAction(request(new URLSearchParams({ intent: 'revoke', applicationId, personId })), origin,
    { hasSession: async () => true, api: async () => Response.json({ applicationId, personId, status: 'active' }) });
  assert.equal(unknownRevoke.headers.get('location'), `${origin}/apps/manage?notice=identity_unavailable`);
});

test('ordinary native request/DNS/lifecycle forms still delegate through their established handler after the grant enhancement', async () => {
  const calls: Array<{ path: string; init: unknown }> = [];
  const requestFields = { intent: 'request', name: 'New app', clientId: 'new-app', platform: 'web', redirectUri: 'https://app.example.test/callback',
    logoutUri: 'https://app.example.test/', backchannelLogoutUri: '', visibility: 'hidden', admission: 'grant_required' };
  const entries: Array<Record<string, string>> = [requestFields, { intent: 'verify', applicationId },
    { intent: 'cancel', applicationId, expectedConfigurationHash: 'a'.repeat(64), reference: 'change-1234' }];
  for (const entry of entries) {
    const response = await handleApplicationGrantAction(request(new URLSearchParams(entry)), origin, { hasSession: async () => true,
      api: async (path, init) => { calls.push({ path, init }); return entry.intent === 'cancel' ? Response.json({ contract: applicationLifecycleContract,
        applicationId, status: 'cancelled', configurationHash: 'b'.repeat(64), changed: true }) : entry.intent === 'request' ? Response.json({
        id: applicationId, clientId: requestFields.clientId, name: requestFields.name, platform: 'web', visibility: requestFields.visibility,
        admission: requestFields.admission, status: 'requested', backchannelLogoutUri: null,
        originVerificationHost: '_accesslobby-verify.app.example.test', originVerificationValue: 'accesslobby-verify=' + 'p'.repeat(43),
      }) : Response.json({ applicationId, originVerified: true, originVerificationHost: '_accesslobby-verify.app.example.test' }); } });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), entry.intent === 'cancel' ? `${origin}/apps/manage/${applicationId}?notice=cancelled` : `${origin}/apps/manage?notice=${entry.intent === 'request' ? 'requested' : 'verified'}`);
  }
  assert.deepEqual(calls.map(call => [call.path, (call.init as { method: string }).method]), [
    ['/v1/applications', 'POST'], [`/v1/applications/${applicationId}/verify-origin`, 'POST'], [`/v1/applications/${applicationId}/cancel`, 'POST'],
  ]);
  assert.deepEqual((calls[0]!.init as { body: object }).body, { name: 'New app', clientId: 'new-app', platform: 'web',
    redirectUri: requestFields.redirectUri, logoutUri: requestFields.logoutUri, backchannelLogoutUri: '', visibility: 'hidden', admission: 'grant_required' });
});

const csvRow = `"${personId}","active","active","active","2026-11-28T12:00:00.000Z","${ownerId}","","","true","Ama Mensah"\r\n`;
const grantCsv = `${applicationGrantsCsvHeader}\r\n${csvRow}`;
const exportRequest = (search = '', method = 'GET') => new Request(`${origin}/apps/manage/${applicationId}/grants/export${search}`, { method });
const exportIdentity = { state: 'ready' as const, person: { id: ownerId, status: 'active' } };
const csvResponse = (csv = grantCsv, headerOverrides: Record<string, string> = {}) => new Response(csv, { headers: {
  'content-type': 'text/csv; charset=utf-8', 'x-accesslobby-export-count': '1', 'x-accesslobby-export-truncated': 'false', ...headerOverrides,
} });

test('owner CSV download uses fixed native route, columns and filename and reports bounded results', async () => {
  assert.equal(applicationGrantsExportHref(applicationId.toUpperCase()), `/apps/manage/${applicationId}/grants/export`);
  for (const id of [null, '', [], `${applicationId}?personId=other`, '../admin']) assert.equal(applicationGrantsExportHref(id), null);
  assert.equal(validApplicationGrantsCsv(grantCsv, 1), true);
  assert.equal(validApplicationGrantsCsv(`${applicationGrantsCsvHeader}\r\n`, 0), true);
  let calls = 0;
  const response = await handleApplicationGrantsExport(exportRequest(), applicationId, { getIdentity: async () => exportIdentity,
    api: async path => { calls++; assert.equal(path, `/v1/applications/${applicationId}/grants/export`); return csvResponse(); } });
  assert.equal(calls, 1); assert.equal(response.status, 200); assert.equal(await response.text(), grantCsv);
  assert.equal(response.headers.get('content-disposition'), `attachment; filename="${applicationGrantsCsvFilename}"`);
  assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8'); assert.match(response.headers.get('cache-control')!, /private.*no-store/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff'); assert.equal(response.headers.get('x-accesslobby-export-count'), '1');
  assert.equal(response.headers.get('x-accesslobby-export-truncated'), 'false');
});

test('grant CSV refuses extra scope, stale authentication and foreign apps without reflecting upstream private data', async () => {
  let calls = 0; const api = async () => { calls++; throw new Error('must not read'); };
  assert.equal((await handleApplicationGrantsExport(exportRequest('', 'POST'), applicationId, { getIdentity: async () => exportIdentity, api })).status, 405);
  assert.equal((await handleApplicationGrantsExport(exportRequest(), 'not-an-id', { getIdentity: async () => exportIdentity, api })).status, 404);
  for (const query of ['?after=' + personId, '?personId=' + personId, '?token=private', '?after=x&after=y']) {
    assert.equal((await handleApplicationGrantsExport(exportRequest(query), applicationId, { getIdentity: async () => exportIdentity, api })).status, 400);
  }
  for (const state of ['signed-out', 'restricted', 'unavailable'] as const) {
    const result = await handleApplicationGrantsExport(exportRequest(), applicationId, { getIdentity: async () => ({ state }), api });
    assert.equal(result.status, state === 'signed-out' ? 401 : state === 'restricted' ? 403 : 503);
  }
  assert.equal(calls, 0);
  for (const status of [401, 403, 404, 409]) {
    const result = await handleApplicationGrantsExport(exportRequest(), applicationId, { getIdentity: async () => exportIdentity,
      api: async () => Response.json({ error: 'private-upstream-error' }, { status }) });
    assert.equal(result.status, status); assert(!(await result.text()).includes('private-upstream-error'));
  }
});

test('grant CSV validation bounds upstream bytes and checks row shape, formulas, count and truncation before serving a file', async () => {
  for (const csv of ['<html>secret</html>', grantCsv.replace('"personId"', '"password"'), grantCsv.replace('"true"', '"false"'),
    grantCsv.replace('"active","active","active"', '"active","revoked","active"'), grantCsv.replace(personId, '=SUM(A1)'),
    grantCsv.replace(personId, '\u200b=SUM(A1)'), grantCsv + csvRow, grantCsv.replace('\r\n', '\n')]) assert.equal(validApplicationGrantsCsv(csv, 1), false);
  for (const upstream of [csvResponse('secret-provider-response'), csvResponse(grantCsv, { 'content-type': 'text/html' }),
    csvResponse(grantCsv, { 'x-accesslobby-export-count': '2' }), csvResponse(grantCsv, { 'x-accesslobby-export-count': '1001' }),
    csvResponse(grantCsv, { 'x-accesslobby-export-truncated': 'true' }), csvResponse(grantCsv, { 'content-length': '1048577' }),
    csvResponse('x'.repeat(1048577)), new Response(new Uint8Array([0xc3, 0x28]), { headers: { 'content-type': 'text/csv', 'x-accesslobby-export-count': '0', 'x-accesslobby-export-truncated': 'false' } })]) {
    const result = await handleApplicationGrantsExport(exportRequest(), applicationId, { getIdentity: async () => exportIdentity, api: async () => upstream });
    assert.equal(result.status, 502); assert.equal(result.headers.get('content-disposition'), null);
    assert(!(await result.text()).includes('secret-provider-response'));
  }
  const unavailable = await handleApplicationGrantsExport(exportRequest(), applicationId, { getIdentity: async () => exportIdentity,
    api: async () => { throw new Error('private-network-value'); } });
  assert.equal(unavailable.status, 503); assert(!(await unavailable.text()).includes('private-network-value'));
});

test('grant CSV adapter refuses inconsistent identity byte declarations while absent or exact lengths remain valid', async () => {
  const bytes = new TextEncoder().encode(grantCsv);
  const upstream = (length: string | null) => new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes.subarray(0, 17)); controller.enqueue(bytes.subarray(17)); controller.close(); },
  }), { headers: { 'content-type': 'text/csv; charset=utf-8', 'x-accesslobby-export-count': '1',
    'x-accesslobby-export-truncated': 'false', ...(length === null ? {} : { 'content-length': length }) } });
  for (const length of ['', '0', String(bytes.byteLength - 1), String(bytes.byteLength + 1)]) {
    const result = await handleApplicationGrantsExport(exportRequest(), applicationId, {
      getIdentity: async () => exportIdentity, api: async () => upstream(length),
    });
    assert.equal(result.status, 502);
    assert.equal(result.headers.get('content-disposition'), null);
    assert.match(result.headers.get('cache-control')!, /private.*no-store/);
    assert.equal(result.headers.get('x-accesslobby-export-error'), 'grant_export_unavailable');
    assert.match(await result.text(), /<h1>The download could not be created<\/h1>/);
  }
  for (const length of [null, String(bytes.byteLength), '0' + bytes.byteLength]) {
    const result = await handleApplicationGrantsExport(exportRequest(), applicationId, {
      getIdentity: async () => exportIdentity, api: async () => upstream(length),
    });
    assert.equal(result.status, 200);
    assert.equal(await result.text(), grantCsv);
  }
});

test('native Fetch preserves compressed grant exports and rejects incomplete transport frames and decoded oversize bodies', async () => {
  const bytes = Buffer.from(grantCsv), gzip = gzipSync(bytes), brotli = brotliCompressSync(bytes);
  const oversized = gzipSync(Buffer.alloc(1024 * 1024 + 1, 120));
  const server = createServer((request, response) => {
    const mode = request.url!.slice(1);
    const content = mode === 'gzip' || mode === 'gzip-truncated' ? gzip : mode === 'br' ? brotli :
      mode === 'oversized' ? oversized : bytes;
    response.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8', 'x-accesslobby-export-count': '1',
      'x-accesslobby-export-truncated': 'false', connection: 'close',
      ...(mode === 'br' ? { 'content-encoding': 'br' } : mode.startsWith('gzip') || mode === 'oversized' ?
        { 'content-encoding': 'gzip' } : mode === 'identity' ? { 'content-encoding': 'identity' } : {}),
      ...(mode === 'chunked' ? {} : { 'content-length': String(content.byteLength + (mode.endsWith('truncated') ? 1 : 0)) }),
    });
    if (mode === 'chunked') response.write(content.subarray(0, 17));
    response.end(mode === 'chunked' ? content.subarray(17) : content);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const upstreamOrigin = `http://127.0.0.1:${address.port}`;
  try {
    for (const [mode, compressedLength] of [['gzip', gzip.byteLength], ['br', brotli.byteLength]] as const) {
      assert.notEqual(compressedLength, bytes.byteLength);
      const native = await fetch(`${upstreamOrigin}/${mode}`);
      assert.equal(native.headers.get('content-length'), String(compressedLength));
      assert.equal(await native.text(), grantCsv); // Fetch decodes the bytes and retains the wire length header.
    }
    for (const mode of ['plain', 'identity', 'chunked', 'gzip', 'br']) {
      const result = await handleApplicationGrantsExport(exportRequest(), applicationId, {
        getIdentity: async () => exportIdentity, api: async () => fetch(`${upstreamOrigin}/${mode}`),
      });
      assert.equal(result.status, 200, mode);
      assert.equal(await result.text(), grantCsv);
      assert.equal(result.headers.get('content-disposition'), `attachment; filename="${applicationGrantsCsvFilename}"`);
    }
    for (const mode of ['plain-truncated', 'gzip-truncated']) {
      const native = await fetch(`${upstreamOrigin}/${mode}`);
      await assert.rejects(native.arrayBuffer()); // Native Fetch already enforces the raw HTTP framing.
      const result = await handleApplicationGrantsExport(exportRequest(), applicationId, {
        getIdentity: async () => exportIdentity, api: async () => fetch(`${upstreamOrigin}/${mode}`),
      });
      assert.equal(result.status, 502, mode);
      assert.equal(result.headers.get('content-disposition'), null);
    }
    const oversizedResult = await handleApplicationGrantsExport(exportRequest(), applicationId, {
      getIdentity: async () => exportIdentity, api: async () => fetch(`${upstreamOrigin}/oversized`),
    });
    assert.equal(oversizedResult.status, 502);
    assert.equal(oversizedResult.headers.get('content-disposition'), null);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
