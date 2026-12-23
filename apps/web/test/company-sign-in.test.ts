import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompanySignInSection } from '../app/security/company-sign-in';
import { companyNotices, disconnectCompany, handleCompanyDisconnect, parseCompanyLinks, readCompanyLinks, type DisconnectResult } from '../lib/company-sign-in';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accounts.example.test', issuer = 'https://signin.example.test/realms/one/';
/** Shape observed from Keycloak 26.8.4 GET /realms/{realm}/account/linked-accounts. */
const linked = { connected: true, providerAlias: 'company-acme', providerName: 'company-acme', displayName: 'Acme Ltd', linkedUsername: 'ada@acme.test', social: false };
const answer = (status: number, body: unknown = null, seen: unknown[] = []) => (async (url: string, init: RequestInit) => {
  seen.push([url, init.method ?? 'GET', init.redirect, (init.headers as Record<string, string>).authorization]);
  return new Response(body === null ? null : JSON.stringify(body), { status });
}) as typeof fetch;

test('connected companies are read with the person\'s own token and their company address is dropped', async () => {
  const seen: unknown[] = [];
  assert.deepEqual(await readCompanyLinks(issuer, 'own-token', answer(200, [linked, { ...linked, connected: false, providerAlias: 'company-other' }], seen)), [{ slug: 'acme', name: 'Acme Ltd' }]);
  assert.deepEqual(seen, [['https://signin.example.test/realms/one/account/linked-accounts?linked=true', 'GET', 'error', 'Bearer own-token']]);
  assert.deepEqual(parseCompanyLinks([]), []);
  for (const value of [null, {}, [null], [{ ...linked, providerAlias: 'google' }], [{ ...linked, displayName: ' ' }], [linked, linked], [{ ...linked, connected: 'yes' }]]) {
    assert.equal(parseCompanyLinks(value), null);
  }
  for (const status of [401, 403, 500]) assert.equal(await readCompanyLinks(issuer, 'own-token', answer(status)), null);
  assert.equal(await readCompanyLinks(issuer, null, answer(200, [])), null);
});

test('disconnecting is done only when the sign-in service confirms it', async () => {
  const seen: unknown[] = [];
  assert.equal(await disconnectCompany(issuer, 'own-token', 'acme', answer(204, null, seen)), 'done');
  assert.deepEqual(seen, [['https://signin.example.test/realms/one/account/linked-accounts/company-acme', 'DELETE', 'error', 'Bearer own-token']]);
  assert.equal(await disconnectCompany(issuer, 'own-token', 'acme', answer(400, {})), 'needs_password');
  for (const status of [200, 401, 403, 404, 500]) assert.equal(await disconnectCompany(issuer, 'own-token', 'acme', answer(status, {})), 'unconfirmed');
  const never = (async () => { throw new Error('must not call'); }) as typeof fetch;
  assert.equal(await disconnectCompany(issuer, null, 'acme', never), 'unconfirmed');
  assert.equal(await disconnectCompany(issuer, 'own-token', '../sessions', never), 'unconfirmed');
});

test('the form needs this site, a confirmation and a signed-in person', async () => {
  const good = 'intent=disconnect-company&company=acme&confirmDisconnect=yes';
  const ready = { state: 'ready', person: { id: '11111111-1111-4111-8111-111111111111', status: 'active' } } as CurrentIdentityResult;
  let calls = 0;
  const run = (body: string, { headers = {}, identity = ready, result = 'done' as DisconnectResult } = {}) => handleCompanyDisconnect(new Request(`${origin}/security/company/action`,
    { method: 'POST', body, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers } }), origin,
  { getIdentity: async () => identity, disconnect: async slug => { calls++; assert.equal(slug, 'acme'); return result; } });
  for (const [result, notice] of [['done', 'company_disconnected'], ['needs_password', 'company_needs_password'], ['unconfirmed', 'company_unconfirmed']] as const) {
    assert.equal((await run(good, { result })).headers.get('location'), `${origin}/security?notice=${notice}`);
    assert.ok(companyNotices[notice]);
  }
  calls = 0;
  assert.equal((await run(good, { headers: { origin: 'https://attacker.invalid' } })).status, 403);
  assert.equal((await run(good, { headers: { 'content-type': 'application/json' } })).status, 400);
  for (const body of ['', good.replace('=yes', '=no'), good.replace('acme', 'Acme'), `${good}&company=other`, `${good}&extra=1`]) assert.equal((await run(body)).status, 400);
  assert.equal((await run(good, { identity: { state: 'signed-out' } as CurrentIdentityResult })).headers.get('location'), `${origin}/auth/login?returnTo=%2Fsecurity`);
  assert.equal((await run(good, { identity: { state: 'restricted' } as CurrentIdentityResult })).status, 403);
  assert.equal(calls, 0);
});

test('the page says who can open the account, and never offers to remove the only way in', () => {
  const page = (companies: Parameters<typeof CompanySignInSection>[0]['companies'], hasPassword: boolean | null) => renderToStaticMarkup(createElement(CompanySignInSection, { companies, hasPassword }));
  assert.equal(page([], true), ''); assert.equal(page(null, true), '');
  assert.match(page(null, false), /could not be checked/);
  const own = page([{ slug: 'acme', name: 'Acme Ltd' }], true);
  assert.match(own, /can open your AccessLobby account/); assert.match(own, /name="company" value="acme"/);
  const only = page([{ slug: 'acme', name: 'Acme Ltd' }], false);
  assert.match(only, /Create a password/); assert.doesNotMatch(only, /<form/);
});
