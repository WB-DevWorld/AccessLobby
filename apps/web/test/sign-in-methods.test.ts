import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import test from 'node:test';
import vm from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest, NextResponse } from 'next/server';
import * as jose from 'jose';
import ts from 'typescript';
import * as oidc from '../lib/oidc';
import * as authReturn from '../lib/auth-return';
import { companySlug } from '../lib/company-sign-in';
import * as features from '../lib/features';
import * as signInActions from '../lib/sign-in-actions';
import { parseSignInAction, signInActionHref, signInActionNotice, signInMethodNotices } from '../lib/sign-in-actions';
import * as signInMethodsModule from '../lib/sign-in-methods';
import { parseSignInMethods, readSignInMethods, removableCredential, type SignInMethods } from '../lib/sign-in-methods';
import { SignInMethodsSection } from '../app/security/sign-in-methods';
import { OperatorStepUpPanel } from '../app/admin/_step-up';
import { operatorSetupHref } from '../lib/sign-in-actions';

const own = { otp: 'c499df04-de2b-484f-b793-e3592389193c', passkey: 'd3b4ee28-7b66-48ee-ba9d-2c12710914c0',
  codes: '7b50eb10-02f3-4e8a-8726-69981b0fc448', firstStep: '6aa85bbd-982e-4fd8-a40f-518ed24fca63' };
const foreign = 'a1b2c3d4-0000-4000-8000-000000000001';

/** Shape observed from Keycloak 26.8.2 GET /realms/{realm}/account/credentials (identifiers replaced). */
function accountResponse({ otp = true, passkey = true, codes = true } = {}) {
  const item = (id: string, type: string, extra: Record<string, unknown> = {}) => ({ credential: { id, type, createdDate: 1797066951064, ...extra } });
  return [
    { type: 'password', category: 'basic-authentication', updateAction: 'UPDATE_PASSWORD', removeable: false,
      userCredentialMetadatas: [item(own.firstStep, 'password', { credentialData: '{"hashIterations":5,"algorithm":"argon2"}' })] },
    { type: 'otp', category: 'two-factor', createAction: 'CONFIGURE_TOTP', removeable: true,
      userCredentialMetadatas: otp ? [item(own.otp, 'otp', { userLabel: 'Work phone', credentialData: '{"subType":"totp","digits":6}' })] : [] },
    { type: 'recovery-authn-codes', category: 'two-factor', createAction: 'CONFIGURE_RECOVERY_AUTHN_CODES', removeable: true,
      userCredentialMetadatas: codes ? [{ infoMessage: { key: 'recovery-codes-number-used', parameters: ['2/12'] },
        ...item(own.codes, 'recovery-authn-codes', { userLabel: 'Recovery codes', credentialData: '{"algorithm":"SHA-512","totalCodes":12,"remainingCodes":10}' }) }] : [] },
    { type: 'webauthn', category: 'two-factor', createAction: 'webauthn-register', removeable: true, userCredentialMetadatas: [] },
    { type: 'webauthn-passwordless', category: 'passwordless', createAction: 'webauthn-register-passwordless', removeable: true,
      userCredentialMetadatas: passkey ? [item(own.passkey, 'webauthn-passwordless', { userLabel: 'Laptop',
        credentialData: '{"credentialPublicKey":"pQECAyYgASFYIFdr","credentialId":"nwfsv3rc"}' })] : [] },
  ];
}

test('action links are a finite list of document navigations to the OIDC route', () => {
  assert.equal(signInActionHref('add-authenticator-app'), '/auth/login?action=add-authenticator-app');
  assert.equal(signInActionHref('add-passkey'), '/auth/login?action=add-passkey');
  assert.equal(signInActionHref('change-password'), '/auth/login?action=change-password');
  assert.equal(signInActionHref('create-recovery-codes'), '/auth/login?action=create-recovery-codes');
  assert.equal(signInActionHref('remove', own.otp), `/auth/login?action=remove&credential=${own.otp}`);
  assert.throws(() => signInActionHref('remove'));
  assert.throws(() => signInActionHref('add-passkey', own.otp));
  assert.throws(() => signInActionHref('remove', 'otp-id'));
  assert.throws(() => signInActionHref('delete_credential' as never));
});

test('only exact known actions map to engine actions; every other request is refused', () => {
  const parse = (query: string) => parseSignInAction(new URLSearchParams(query));
  assert.deepEqual(parse('action=add-authenticator-app'), { action: 'add-authenticator-app', kcAction: 'CONFIGURE_TOTP', credential: null, consoleReturn: null });
  assert.deepEqual(parse('action=add-passkey'), { action: 'add-passkey', kcAction: 'webauthn-register-passwordless', credential: null, consoleReturn: null });
  assert.deepEqual(parse('action=add-security-key'), { action: 'add-security-key', kcAction: 'webauthn-register', credential: null, consoleReturn: null });
  assert.deepEqual(parse('action=change-password'), { action: 'change-password', kcAction: 'UPDATE_PASSWORD', credential: null, consoleReturn: null });
  assert.deepEqual(parse(`action=remove&credential=${own.otp}`), { action: 'remove', kcAction: `delete_credential:${own.otp}`, credential: own.otp, consoleReturn: null });
  for (const query of ['action=CONFIGURE_TOTP', 'action=delete_credential', 'action=add-passkey&action=add-passkey',
    'action=add-passkey&returnTo=%2Faccount', 'action=add-passkey&intent=switch', 'action=add-passkey&kc_action=UPDATE_EMAIL',
    'action=remove', `action=remove&credential=${own.otp.toUpperCase()}`, `action=remove&credential=${own.otp}&credential=${own.otp}`,
    'action=remove&credential=otp-id', `action=add-passkey&credential=${own.otp}`, `action=remove&credential=${own.otp}:x`, 'action=']) {
    assert.equal(parse(query), null, query);
  }
});

test('the engine result is reported only for the requested action', () => {
  assert.equal(signInActionNotice('CONFIGURE_TOTP', 'CONFIGURE_TOTP', 'success'), 'authenticator_app_added');
  assert.equal(signInActionNotice(`delete_credential:${own.otp}`, 'delete_credential', 'success'), 'sign_in_method_removed');
  assert.equal(signInActionNotice('webauthn-register-passwordless', 'webauthn-register-passwordless', 'success'), 'passkey_added');
  assert.equal(signInActionNotice('webauthn-register', 'webauthn-register', 'success'), 'security_key_added');
  assert.equal(signInActionNotice('CONFIGURE_TOTP', 'CONFIGURE_TOTP', 'cancelled'), 'sign_in_method_unchanged');
  assert.equal(signInActionNotice('CONFIGURE_TOTP', 'CONFIGURE_TOTP', 'error'), 'sign_in_method_not_changed');
  assert.equal(signInActionNotice('CONFIGURE_TOTP', null, null), 'sign_in_method_not_changed');
  assert.equal(signInActionNotice('CONFIGURE_TOTP', 'UPDATE_PASSWORD', 'success'), 'sign_in_method_not_changed');
  assert.equal(signInActionNotice('UPDATE_EMAIL', 'UPDATE_EMAIL', 'success'), 'sign_in_method_not_changed');
  for (const key of ['authenticator_app_added', 'passkey_added', 'password_changed', 'recovery_codes_saved', 'sign_in_method_removed',
    'sign_in_method_unchanged', 'sign_in_method_not_changed', 'sign_in_method_unavailable', 'sign_in_method_person_changed']) {
    assert.ok(signInMethodNotices[key]?.text, key);
  }
});

test('the account answer keeps identifiers, labels, dates and remaining codes only', () => {
  const methods = parseSignInMethods(accountResponse())!;
  assert.deepEqual(methods.offered.sort(), ['authenticatorApp', 'passkey', 'password', 'recoveryCodes', 'securityKey']);
  assert.deepEqual(methods.authenticatorApp, [{ id: own.otp, label: 'Work phone', createdAt: new Date(1797066951064).toISOString(), remainingCodes: null }]);
  assert.equal(methods.recoveryCodes[0]!.remainingCodes, 10);
  assert.equal(methods.passkey[0]!.label, 'Laptop');
  const serialized = JSON.stringify(methods);
  for (const secret of ['argon2', 'hashIterations', 'credentialPublicKey', 'nwfsv3rc', 'totalCodes']) assert.doesNotMatch(serialized, new RegExp(secret));
  assert.ok(removableCredential(methods, own.otp) && removableCredential(methods, own.passkey) && removableCredential(methods, own.codes));
  assert.equal(removableCredential(methods, own.firstStep), false, 'a password is never removed here');
  assert.equal(removableCredential(methods, foreign), false);
});

test('malformed, federated or unexpected account answers are unknown, never partial', () => {
  const variants: unknown[] = [null, {}, 'x', [], accountResponse().slice(1), Array.from({ length: 21 }, () => accountResponse()[0])];
  const placeholder = accountResponse(); (placeholder[1]!.userCredentialMetadatas as unknown[]) = [{ credential: { id: 'otp-id', type: 'otp' } }];
  const mismatched = accountResponse(); (mismatched[1]!.userCredentialMetadatas[0] as { credential: { type: string } }).credential.type = 'password';
  const duplicated = [...accountResponse(), accountResponse()[1]];
  const labelled = accountResponse(); (labelled[1]!.userCredentialMetadatas[0] as unknown as { credential: { userLabel: unknown } }).credential.userLabel = { html: '<b>' };
  variants.push(placeholder, mismatched, duplicated, labelled);
  for (const value of variants) assert.equal(parseSignInMethods(value), null);
  const control = accountResponse(); (control[1]!.userCredentialMetadatas[0] as unknown as { credential: { userLabel: string } }).credential.userLabel = 'Phone\u0000\nname';
  assert.equal(parseSignInMethods(control)!.authenticatorApp[0]!.label, 'Phone  name');
  const unknownType = [...accountResponse(), { type: 'oid4vc', userCredentialMetadatas: [] }];
  assert.ok(parseSignInMethods(unknownType), 'other engine types are ignored, not shown');
});

const listen = async (server: Server) => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return `http://127.0.0.1:${(server.address() as { port: number }).port}`; };
const close = (server: Server) => new Promise<void>(resolve => server.close(() => resolve()));
async function withIssuer(handler: (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void, work: (issuer: string) => Promise<void>) {
  const previous = process.env.OIDC_ISSUER;
  const server = createServer(handler);
  try { process.env.OIDC_ISSUER = `${await listen(server)}/realms/accesslobby-first-party`; await work(process.env.OIDC_ISSUER); }
  finally { await close(server); if (previous === undefined) delete process.env.OIDC_ISSUER; else process.env.OIDC_ISSUER = previous; }
}

test('the read uses the person\'s own bearer at the configured issuer only and never follows a redirect', async () => {
  const seen: { path?: string; authorization?: string; accept?: string }[] = [];
  await withIssuer((request, response) => {
    seen.push({ path: request.url, authorization: request.headers.authorization, accept: request.headers.accept });
    response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(accountResponse()));
  }, async () => {
    const methods = await readSignInMethods('owned-person-token');
    assert.equal(methods?.authenticatorApp.length, 1);
  });
  assert.deepEqual(seen, [{ path: '/realms/accesslobby-first-party/account/credentials', authorization: 'Bearer owned-person-token', accept: 'application/json' }]);
  for (const [status, headers, body] of [[302, { location: 'http://127.0.0.1:9/elsewhere' }, ''], [401, {}, '{}'], [200, { 'content-type': 'text/html' }, '[]'],
    [200, { 'content-type': 'application/json' }, '{not json'], [404, { 'content-type': 'application/json' }, '[]']] as const) {
    await withIssuer((_request, response) => { response.writeHead(status, headers as Record<string, string>); response.end(body); },
      async () => assert.equal(await readSignInMethods('owned-person-token'), null, String(status)));
  }
});

test('the security section shows status and engine actions without inline code, and only unknown status when unread', () => {
  const html = renderToStaticMarkup(createElement(SignInMethodsSection, { methods: parseSignInMethods(accountResponse()) }));
  for (const text of ['Sign-in methods', 'Two-step sign-in', 'Passkeys', 'Recovery codes', 'Work phone', 'Laptop', '10 left', 'well protected']) assert.match(html, new RegExp(text, 'i'));
  for (const href of ['/auth/login?action=change-password', '/auth/login?action=add-authenticator-app', '/auth/login?action=add-passkey',
    '/auth/login?action=create-recovery-codes', `/auth/login?action=remove&amp;credential=${own.otp}`, `/auth/login?action=remove&amp;credential=${own.passkey}`]) {
    assert.ok(html.includes(`href="${href}"`), href);
  }
  assert.doesNotMatch(html, new RegExp(`credential=${own.firstStep}`));
  assert.doesNotMatch(html, /<script|style=|on[a-z]+=|kc_action/i, 'nonce CSP: no inline script, style or handler');
  const none = renderToStaticMarkup(createElement(SignInMethodsSection, { methods: parseSignInMethods(accountResponse({ otp: false, passkey: false, codes: false })) }));
  assert.match(none, /Off/); assert.match(none, /Add authenticator app/);
  // Off: the next step leads, with one obvious way to turn it on and a security-key alternative.
  assert.match(none, /Two-step sign-in is off/); assert.match(none, />Turn on two-step sign-in</);
  assert.ok(none.indexOf('Turn on two-step sign-in') < none.indexOf('Add authenticator app'), 'the call to action comes before the cards');
  assert.ok(none.includes('href="/auth/login?action=add-security-key"'));
  // On without recovery codes: the next step is saving them.
  const noCodes = renderToStaticMarkup(createElement(SignInMethodsSection, { methods: parseSignInMethods(accountResponse({ codes: false })) }));
  assert.match(noCodes, /One more step: save recovery codes/);
  assert.doesNotMatch(none, /Recovery codes/, 'recovery codes are offered only with a second step');
  const onlyCodes = renderToStaticMarkup(createElement(SignInMethodsSection, { methods: parseSignInMethods(accountResponse({ otp: false, passkey: false })) }));
  assert.match(onlyCodes, /only second step/);
  const unknown = renderToStaticMarkup(createElement(SignInMethodsSection, { methods: null }));
  assert.match(unknown, /could not be checked/);
  assert.doesNotMatch(unknown, /action=add-|action=remove|Off|On</);
  assert.match(unknown, /action=change-password/);
});

function jwt(claims: Record<string, unknown>) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part(claims)}.signature`;
}

/** The actual login route with owned session and account boundaries. */
function loginRoute({ token, methods }: { token: string | null; methods?: SignInMethods | null }) {
  const counts = { methodReads: 0 };
  const source = readFileSync(new URL('../app/auth/login/route.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports: { GET?: (request: Request) => Promise<NextResponse> } = {};
  vm.runInNewContext(compiled, { exports, URL, URLSearchParams, Request, require(name: string) {
    if (name === 'next/headers') return { cookies: async () => ({ has: () => false }) };
    if (name === 'next/server') return { NextResponse };
    if (name === 'jose') return jose;
    if (name === '@/lib/oidc') return oidc;
    if (name === '@/lib/features') return features;
    if (name === '@/lib/registration') return { isRegistrationOpen: async () => true };
    if (name === '@/lib/email-verification') return { emailVerificationPath: '/verify-email' };
    if (name === '@/lib/two-step') return { twoStepPath: '/two-step' };
    if (name === '@/lib/company-sign-in') return { companySlug };
    if (name === '@/lib/auth-return') return authReturn;
    if (name === '@/lib/sign-in-actions') return signInActions;
    if (name === '@/lib/current-identity') return { getCurrentAccessToken: async () => token };
    if (name === '@/lib/sign-in-methods') return { ...signInMethodsModule, readSignInMethods: async () => { counts.methodReads++; return methods ?? null; } };
    throw new Error('Unexpected login fixture module ' + name);
  } });
  return { GET: exports.GET!, counts };
}

async function usingIssuer(work: (discoveries: () => number) => Promise<void>) {
  const names = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET'] as const;
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const fetcher = globalThis.fetch; let discoveries = 0;
  Object.assign(process.env, { WEB_BASE_URL: 'http://localhost:3000', OIDC_ISSUER: 'https://iam.example.test/realms/accesslobby-first-party',
    OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: Buffer.alloc(32, 7).toString('base64url') });
  globalThis.fetch = async () => { discoveries++; return Response.json({ issuer: process.env.OIDC_ISSUER,
    authorization_endpoint: 'https://iam.example.test/realms/accesslobby-first-party/protocol/openid-connect/auth',
    token_endpoint: 'https://iam.example.test/token', jwks_uri: 'https://iam.example.test/certs', end_session_endpoint: 'https://iam.example.test/logout' }); };
  try { await work(() => discoveries); }
  finally {
    globalThis.fetch = fetcher;
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  }
}
const document = (path: string) => new Request(`http://localhost:3000${path}`, { headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' } });

test('an action starts the engine action for the person signed in to this web session only', async () => usingIssuer(async discoveries => {
  const route = loginRoute({ token: jwt({ sub: 'subject-of-this-session' }) });
  const response = await route.GET(document('/auth/login?action=add-authenticator-app'));
  const destination = new URL(response.headers.get('location')!);
  assert.equal(destination.origin + destination.pathname, 'https://iam.example.test/realms/accesslobby-first-party/protocol/openid-connect/auth');
  assert.equal(destination.searchParams.get('kc_action'), 'CONFIGURE_TOTP');
  assert.equal(destination.searchParams.get('prompt'), null);
  assert.equal(destination.searchParams.get('acr_values'), null);
  assert.equal(destination.searchParams.get('code_challenge_method'), 'S256');
  const flow = await oidc.unseal(response.cookies.get('al-flow')!.value);
  assert.equal(flow.state, destination.searchParams.get('state'));
  assert.equal(flow.nonce, destination.searchParams.get('nonce'));
  assert.deepEqual([flow.returnTo, flow.kcAction, flow.expectedSubject], ['/security', 'CONFIGURE_TOTP', 'subject-of-this-session']);
  assert.equal(discoveries(), 1);
}));

test('signed-out, unknown or foreign-credential actions contact no issuer and set no flow', async () => usingIssuer(async discoveries => {
  const signedOut = loginRoute({ token: null });
  let response = await signedOut.GET(document('/auth/login?action=add-passkey'));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security');
  assert.equal(response.headers.get('set-cookie'), null);
  const unreadable = loginRoute({ token: 'not-a-jwt' });
  response = await unreadable.GET(document('/auth/login?action=add-passkey'));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security');
  const signedIn = loginRoute({ token: jwt({ sub: 'subject-of-this-session' }), methods: parseSignInMethods(accountResponse()) });
  for (const path of ['/auth/login?action=CONFIGURE_TOTP', '/auth/login?action=add-passkey&returnTo=%2Faccount', '/auth/login?action=change-password&returnTo=%2Fadmin', '/auth/login?action=add-passkey&intent=operator']) {
    response = await signedIn.GET(document(path));
    assert.equal(response.headers.get('location'), 'http://localhost:3000/security?notice=sign_in_method_not_changed', path);
    assert.equal(response.headers.get('set-cookie'), null);
  }
  for (const credential of [foreign, own.firstStep]) {
    response = await signedIn.GET(document(`/auth/login?action=remove&credential=${credential}`));
    assert.equal(response.headers.get('location'), 'http://localhost:3000/security?notice=sign_in_method_unavailable');
    assert.equal(response.headers.get('set-cookie'), null);
  }
  const unknownMethods = loginRoute({ token: jwt({ sub: 'subject-of-this-session' }), methods: null });
  response = await unknownMethods.GET(document(`/auth/login?action=remove&credential=${own.otp}`));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security?notice=sign_in_method_unavailable');
  assert.equal(discoveries(), 0);
  const prefetch = await signedIn.GET(new Request('http://localhost:3000/auth/login?action=add-passkey', { headers: { 'next-router-prefetch': '1' } }));
  assert.equal(prefetch.status, 204);
}));

test('removal names one of the person\'s own credentials in the engine action', async () => usingIssuer(async () => {
  const route = loginRoute({ token: jwt({ sub: 'subject-of-this-session' }), methods: parseSignInMethods(accountResponse()) });
  const response = await route.GET(document(`/auth/login?action=remove&credential=${own.passkey}`));
  assert.equal(new URL(response.headers.get('location')!).searchParams.get('kc_action'), `delete_credential:${own.passkey}`);
  assert.equal(route.counts.methodReads, 1);
  const flow = await oidc.unseal(response.cookies.get('al-flow')!.value);
  assert.equal(flow.kcAction, `delete_credential:${own.passkey}`);
}));

test('a company start address names one company and carries nothing else', async () => usingIssuer(async discoveries => {
  const route = loginRoute({ token: null });
  const response = await route.GET(document('/auth/login?intent=company&company=acme&returnTo=%2Fapps'));
  const url = new URL(response.headers.get('location')!);
  assert.equal(url.searchParams.get('kc_idp_hint'), 'company-acme');
  assert.equal(url.searchParams.get('acr_values'), null);
  assert.equal(response.cookies.get('al-flow')!.maxAge, 1800);
  assert.equal((await oidc.unseal(response.cookies.get('al-flow')!.value)).returnTo, '/apps');
  const before = discoveries();
  for (const query of ['intent=company', 'company=acme', 'intent=switch&company=acme', 'intent=company&company=acme&company=other', 'intent=company&company=Acme',
    'intent=company&company=a', 'intent=company&company=-acme', 'intent=company&company=acme%0a', 'intent=company&company=' + 'a'.repeat(31), 'intent=company&company=acme&returnTo=https%3A%2F%2Fevil.test']) {
    assert.equal((await route.GET(document('/auth/login?' + query))).headers.get('location'), 'http://localhost:3000/?error=login_failed', query);
  }
  assert.equal(discoveries(), before);
}));

test('authorization URLs carry kc_action only from the finite list and never with another intent', () => {
  const previous = { WEB_BASE_URL: process.env.WEB_BASE_URL, OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID };
  Object.assign(process.env, { WEB_BASE_URL: 'http://localhost:3000', OIDC_CLIENT_ID: 'accesslobby-web' });
  try {
    const doc = { authorization_endpoint: 'https://iam.example.test/auth' }, flow = { state: 's', nonce: 'n', codeChallenge: 'c' };
    assert.equal(oidc.authorizationUrl(doc, flow, null).searchParams.has('kc_action'), false);
    assert.equal(oidc.authorizationUrl(doc, flow, null, 'UPDATE_PASSWORD').searchParams.get('kc_action'), 'UPDATE_PASSWORD');
    assert.throws(() => oidc.authorizationUrl(doc, flow, 'operator', 'UPDATE_PASSWORD'));
    assert.throws(() => oidc.authorizationUrl(doc, flow, null, 'UPDATE_PASSWORD&prompt=none'));
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

/** The actual callback with owned exchange and account boundaries. */
function callbackRoute(pending: Record<string, unknown>, subject: string) {
  const counts = { resolutions: 0 };
  const source = readFileSync(new URL('../app/auth/callback/route.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports: { GET?: (request: NextRequest) => Promise<NextResponse> } = {};
  class AccountResolutionError extends Error {}
  vm.runInNewContext(compiled, { exports, URL, URLSearchParams, Date, require(name: string) {
    if (name === 'next/server') return { NextResponse };
    if (name === 'next/headers') return { cookies: async () => ({ get: () => ({ value: 'owned-pending-flow' }) }) };
    if (name === '@/lib/contexts') return { contextCookie: () => 'al-context' };
    if (name === '@/lib/auth-return') return authReturn;
    if (name === '@/lib/sign-in-actions') return signInActions;
    if (name === '@/lib/remembered-accounts') return { rememberAccount: async () => {}, rememberedAccountsCookie: () => 'al-accounts' };
    if (name === '@/lib/session-receipt') return { webSessionPayload: () => ({}) };
    if (name === '@/lib/two-step') return { checkTwoStepSignIn: async () => 'unknown', rememberTwoStep: () => {} };
    if (name === '@/lib/account-merge') return { mergeCookie: () => 'al-merge', closedAccountPage: '/accounts/merge/closed', closedCookieSeconds: 600, readClosedMerge: async () => null };
    if (name === '@/lib/account-landing') return { AccountResolutionError, resolveAccountSession: async () => { counts.resolutions++; return { destination: '/account' }; } };
    if (name === '@/lib/oidc') return { origin: () => 'http://localhost:3000', issuer: () => 'https://iam.example.test', sessionCookieSeconds: 2592000, sessionOver: async () => false, secureCookie: () => false, flowCookie: () => 'al-flow', askedCookie: () => 'al-asked', askedSeconds: 600, sessionCookie: () => 'al-session',
      unseal: async () => ({ state: 'owned-state', verifier: 'v', nonce: 'n', ...pending }),
      exchange: async () => ({ access_token: 'owned-access', subject, expires_at: Math.floor(Date.now() / 1000) + 300 }),
      sealUntil: async () => 'owned-new-session', clearCookie: (response: NextResponse, name: string) => response.cookies.set(name, '', { maxAge: 0 }) };
    throw new Error('Unexpected callback fixture module ' + name);
  } });
  return { GET: exports.GET!, counts };
}
const callbackRequest = (extra = '') => new NextRequest(`http://localhost:3000/auth/callback?state=owned-state&code=owned-code${extra}`,
  { headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' } });

test('a completed engine action returns to the security page with its own result for the same person', async () => {
  const pending = { returnTo: '/security', kcAction: 'CONFIGURE_TOTP', expectedSubject: 'same-person' };
  let route = callbackRoute(pending, 'same-person');
  let response = await route.GET(callbackRequest('&kc_action=CONFIGURE_TOTP&kc_action_status=success'));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security?notice=authenticator_app_added');
  assert.equal(response.cookies.get('al-session')?.value, 'owned-new-session');
  route = callbackRoute(pending, 'same-person');
  response = await route.GET(callbackRequest('&kc_action=CONFIGURE_TOTP&kc_action_status=cancelled'));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security?notice=sign_in_method_unchanged');
  route = callbackRoute({ ...pending, kcAction: `delete_credential:${own.otp}` }, 'same-person');
  response = await route.GET(callbackRequest('&kc_action=delete_credential&kc_action_status=success'));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security?notice=sign_in_method_removed');
  route = callbackRoute({ returnTo: '/security' }, 'same-person');
  response = await route.GET(callbackRequest('&kc_action=CONFIGURE_TOTP&kc_action_status=success'));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security', 'an ordinary sign-in ignores engine action parameters');
});

test('an engine page completed as another person never replaces this web session', async () => {
  const route = callbackRoute({ returnTo: '/security', kcAction: 'webauthn-register-passwordless', expectedSubject: 'web-session-person' }, 'someone-else');
  const response = await route.GET(callbackRequest('&kc_action=webauthn-register-passwordless&kc_action_status=success'));
  assert.equal(response.headers.get('location'), 'http://localhost:3000/security?notice=sign_in_method_person_changed');
  assert.equal(response.cookies.get('al-session'), undefined);
  assert.equal(response.cookies.get('al-flow')?.value, '');
  assert.equal(route.counts.resolutions, 0);
  for (const pending of [{ returnTo: '/security', kcAction: 'CONFIGURE_TOTP' }, { returnTo: '/account', kcAction: 'CONFIGURE_TOTP', expectedSubject: 'p' }]) {
    const refused = await callbackRoute(pending, 'p').GET(callbackRequest('&kc_action_status=success'));
    assert.equal(refused.headers.get('location'), 'http://localhost:3000/?error=login_failed');
    assert.equal(refused.cookies.get('al-session'), undefined);
  }
});

test('an operator may add a key or passkey from one console page, and only those', () => {
  const parse = (query: string) => parseSignInAction(new URLSearchParams(query));
  assert.equal(operatorSetupHref('add-security-key', '/admin/people'), '/auth/login?action=add-security-key&returnTo=%2Fadmin%2Fpeople');
  assert.equal(operatorSetupHref('add-passkey', 'https://attacker.example/admin'), '/auth/login?action=add-passkey&returnTo=%2Fadmin');
  assert.throws(() => operatorSetupHref('remove' as never, '/admin'));
  assert.equal(parse('action=add-passkey&returnTo=%2Fadmin%2Fpeople')?.consoleReturn, '/admin/people');
  for (const query of ['action=add-passkey&returnTo=%2Faccount', 'action=add-passkey&returnTo=', 'action=add-passkey&returnTo=%2Fadmin&returnTo=%2Fadmin',
    'action=add-passkey&returnTo=%2Fadmin%2Faudit%2Fexport', 'action=add-passkey&returnTo=https%3A%2F%2Fattacker.example%2Fadmin',
    'action=add-passkey&returnTo=%2Fadmin&intent=operator', 'action=create-recovery-codes&returnTo=%2Fadmin',
    `action=remove&credential=${own.otp}&returnTo=%2Fadmin`]) assert.equal(parse(query), null, query);
});

test('the console page is sealed with the action and used only after the key or passkey is added', async () => usingIssuer(async () => {
  const response = await loginRoute({ token: jwt({ sub: 'operator' }) }).GET(document('/auth/login?action=add-security-key&returnTo=%2Fadmin%2Fpeople'));
  const flow = await oidc.unseal(response.cookies.get('al-flow')!.value);
  assert.deepEqual([flow.returnTo, flow.kcAction, flow.consoleReturn], ['/security', 'webauthn-register', '/admin/people']);
  const back = async (pending: object, subject: string, status: string) => (await callbackRoute({ returnTo: '/security', kcAction: 'webauthn-register',
    expectedSubject: 'operator', consoleReturn: '/admin/people', ...pending }, subject).GET(callbackRequest(`&kc_action=webauthn-register&kc_action_status=${status}`))).headers.get('location');
  assert.equal(await back({}, 'operator', 'success'), 'http://localhost:3000/admin/people');
  assert.equal(await back({}, 'operator', 'cancelled'), 'http://localhost:3000/security?notice=sign_in_method_unchanged');
  assert.equal(await back({}, 'someone-else', 'success'), 'http://localhost:3000/security?notice=sign_in_method_person_changed');
  assert.equal(await back({ consoleReturn: 'https://attacker.example/admin' }, 'operator', 'success'), 'http://localhost:3000/security?notice=security_key_added');
}));

test('the console offers every kind of first second step, then names the ones a person has', () => {
  const render = (methods: SignInMethods | null) => renderToStaticMarkup(createElement(OperatorStepUpPanel, { methods, returnTo: '/admin/people' }));
  const none = render(parseSignInMethods(accountResponse({ otp: false, passkey: false, codes: false })));
  assert.match(none, /<h1>Set up a second sign-in step<\/h1>/);
  for (const href of ['/auth/login?intent=operator&amp;returnTo=%2Fadmin%2Fpeople', '/auth/login?action=add-security-key&amp;returnTo=%2Fadmin%2Fpeople',
    '/auth/login?action=add-passkey&amp;returnTo=%2Fadmin%2Fpeople']) assert(none.includes(`href="${href}"`), href);
  assert.doesNotMatch(none, /Verify access/);
  const withoutPasskeys = render(parseSignInMethods(accountResponse({ otp: false, codes: false }).filter(item => item.type !== 'webauthn-passwordless')));
  assert.doesNotMatch(withoutPasskeys, /add-passkey/);
  const passkeyOnly = render(parseSignInMethods(accountResponse({ otp: false, codes: false })));
  assert.match(passkeyOnly, /<h1>Verify operator access<\/h1>/); assert.match(passkeyOnly, /with your passkey\./); assert.match(passkeyOnly, />Verify access</);
  assert.match(render(parseSignInMethods(accountResponse())), /with your authenticator app, your passkey or a recovery code\./);
  const unknown = render(null);
  assert.match(unknown, /<h1>Verify operator access<\/h1>/); assert.match(unknown, />Verify access</); assert.doesNotMatch(unknown, /Set up/);
});
