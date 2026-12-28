import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { GET } from '../app/auth/login/route';
import { unseal } from '../lib/oidc';

async function usingLogin(work: (calls: () => number) => Promise<void>) {
  const names = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET'] as const;
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const fetcher = globalThis.fetch; let calls = 0;
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_ISSUER = 'https://navigation.iam.example.test/realms/accesslobby';
  process.env.OIDC_CLIENT_ID = 'accesslobby-web'; process.env.SESSION_SECRET = Buffer.alloc(32, 17).toString('base64url');
  globalThis.fetch = async () => { calls++; return Response.json({ issuer: process.env.OIDC_ISSUER,
    authorization_endpoint: 'https://navigation.iam.example.test/auth', token_endpoint: 'https://navigation.iam.example.test/token',
    jwks_uri: 'https://navigation.iam.example.test/jwks', end_session_endpoint: 'https://navigation.iam.example.test/logout' }); };
  try { await work(() => calls); }
  finally {
    globalThis.fetch = fetcher;
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  }
}

test('background RSC and speculative requests cannot start sign-in or replace a pending flow cookie', async () => usingLogin(async calls => {
  const backgroundHeaders: Record<string, string>[] = [{ rsc: '1' }, { 'next-router-prefetch': '1' }, { purpose: 'prefetch' },
    { 'sec-purpose': 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }];
  for (const headers of backgroundHeaders) {
    const response = await GET(new Request('http://localhost:3000/auth/login?intent=switch', { headers }));
    assert.equal(response.status, 204); assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('location'), null); assert.equal(await response.text(), '');
    assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
  }
  assert.equal(calls(), 0, 'Background navigation must not even contact the issuer');
}));

test('HEAD metadata requests cannot start OIDC or replace a pending sign-in flow', async () => usingLogin(async calls => {
  const response = await GET(new Request('http://localhost:3000/auth/login?intent=switch&returnTo=%2Fsecurity', { method: 'HEAD' }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
  assert.equal(calls(), 0, 'A metadata probe is not a deliberate native sign-in');
}));

test('a deliberate document sign-in still seals its native challenge and requested invitation continuation', async () => usingLogin(async () => {
  const returnTo = '/invitations/b81b1db0-98b3-4e61-9922-e1bedfefba11';
  const response = await GET(new Request(`http://localhost:3000/auth/login?intent=switch&returnTo=${encodeURIComponent(returnTo)}`,
    { headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' } }));
  const destination = new URL(response.headers.get('location')!);
  assert.equal(destination.origin, 'https://navigation.iam.example.test'); assert.equal(destination.searchParams.get('prompt'), 'login');
  assert.equal(destination.searchParams.get('code_challenge_method'), 'S256');
  const flow = await unseal(response.cookies.get('al-flow')!.value);
  assert.equal(flow.state, destination.searchParams.get('state')); assert.equal(flow.returnTo, returnTo);
  assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /al-session=/);
}));

test('every rendered OIDC entry uses document navigation rather than a client router Link', () => {
  const paths = ['components/account-menu.tsx', 'components/public-shell.tsx', 'components/ui.tsx', 'app/page.tsx',
    'app/help/page.tsx', 'app/recovery/page.tsx', 'app/recovery/request/page.tsx', 'app/security/recovery-key/page.tsx', 'app/accounts/merge/page.tsx', 'app/accounts/merge/closed/page.tsx', 'app/admin/_components.tsx', 'app/admin/_step-up.tsx', 'app/invitations/[id]/page.tsx', 'app/security/sign-in-methods.tsx'];
  const routed: string[] = [];
  for (const path of paths) {
    const source = ts.createSourceFile(path, readFileSync(new URL('../' + path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function inspect(node: ts.Node) {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'Link') {
        const href = node.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'href');
        if (href && /\/auth\/login|invitationLoginPath\(/.test(href.getText(source))) routed.push(path);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
  assert.deepEqual(routed, [], 'OIDC starts must not be prefetched or fetched as RSC navigations');
});
