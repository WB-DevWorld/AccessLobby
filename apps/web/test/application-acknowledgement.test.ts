import assert from 'node:assert/strict';
import test from 'node:test';
import { handleApplicationGrantAction } from '../lib/application-grants';

const origin = 'https://accesslobby.example.test';
const applicationId = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const otherId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187';
const fields = { name: 'Owned new application', clientId: 'owned-new-app', platform: 'web',
  redirectUri: 'https://app.example.test/callback', logoutUri: 'https://app.example.test/',
  backchannelLogoutUri: '', visibility: 'hidden', admission: 'grant_required' };
const proof = { originVerificationHost: '_accesslobby-verify.app.example.test',
  originVerificationValue: 'accesslobby-verify=' + 'p'.repeat(43) };
const requestReply = { id: applicationId, name: fields.name, clientId: fields.clientId, platform: fields.platform,
  backchannelLogoutUri: null, visibility: fields.visibility, admission: fields.admission, status: 'requested', ...proof };
const verifyReply = { applicationId, originVerified: true, originVerificationHost: proof.originVerificationHost };
const request = (intent: 'request' | 'verify') => new Request(origin + '/apps/action', { method: 'POST',
  headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(intent === 'request' ? { intent, ...fields } : { intent, applicationId }) });

for (const intent of ['request', 'verify'] as const) {
  test(`native ${intent} never reports success for an unconfirmed or foreign acknowledgement`, async () => {
    const bodies = intent === 'request' ? [{}, [], null, { id: applicationId },
      { ...requestReply, id: 'not-an-id' }, { ...requestReply, clientId: 'another-app' },
      { ...requestReply, name: 'Another application' }, { ...requestReply, platform: 'wordpress' },
      { ...requestReply, status: 'active' }, { ...requestReply, admission: 'authenticated_open' },
      { ...requestReply, visibility: 'discoverable' }, { ...requestReply, backchannelLogoutUri: fields.redirectUri },
      { ...requestReply, originVerificationHost: '_accesslobby-verify.foreign.example.test' },
      { ...requestReply, originVerificationValue: '' }] : [{}, [], null, { applicationId },
      { ...verifyReply, applicationId: otherId }, { ...verifyReply, originVerified: false },
      { ...verifyReply, originVerified: 'true' }, { ...verifyReply, originVerificationHost: '' }];
    for (const reply of bodies) {
      let calls = 0;
      const response = await handleApplicationGrantAction(request(intent), origin, {
        hasSession: async () => true, api: async path => {
          calls++; assert.equal(path, intent === 'request' ? '/v1/applications' : `/v1/applications/${applicationId}/verify-origin`);
          return Response.json(reply);
        },
      });
      assert.equal(calls, 1, 'An uncertain write is never retried');
      assert.equal(response.headers.get('location'), `${origin}/apps/manage?notice=identity_unavailable`);
      assert.match(response.headers.get('cache-control')!, /private.*no-store/);
    }
    for (const response of [new Response('private-upstream-not-json'), new Response(null, { status: 204 })]) {
      const result = await handleApplicationGrantAction(request(intent), origin, { hasSession: async () => true, api: async () => response });
      assert.equal(result.headers.get('location'), `${origin}/apps/manage?notice=identity_unavailable`);
    }
  });
}

test('native app request and DNS verification retain actual API acknowledgements and never claim activation', async () => {
  for (const intent of ['request', 'verify'] as const) {
    const response = await handleApplicationGrantAction(request(intent), origin, {
      hasSession: async () => true, api: async (path, init) => {
        assert.equal(path, intent === 'request' ? '/v1/applications' : `/v1/applications/${applicationId}/verify-origin`);
        assert.deepEqual(init, intent === 'request' ? { method: 'POST', body: fields } : { method: 'POST' });
        return Response.json(intent === 'request' ? requestReply : verifyReply);
      },
    });
    assert.equal(response.headers.get('location'), `${origin}/apps/manage?notice=${intent === 'request' ? 'requested' : 'verified'}`);
    assert(!response.headers.get('location')!.includes('active'));
  }
});

test('request acknowledgement supports the existing default-web, registered-backchannel and WordPress profiles', async () => {
  const { platform: _platform, ...withoutPlatform } = fields;
  const variants: Array<Record<string, string>> = [withoutPlatform,
    { ...fields, backchannelLogoutUri: 'https://app.example.test/backchannel' },
    { ...fields, platform: 'wordpress', redirectUri: 'https://shop.example.test/gh/wp-login.php?action=al_callback',
      logoutUri: 'https://shop.example.test/gh/wp-login.php?action=al_signed_out',
      backchannelLogoutUri: 'https://shop.example.test/gh/wp-json/accesslobby/v1/backchannel-logout' }];
  for (const submitted of variants) {
    const command = new Request(origin + '/apps/action', { method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ intent: 'request', ...submitted }) });
    const response = await handleApplicationGrantAction(command, origin, { hasSession: async () => true,
      api: async (_path, init) => {
        assert.deepEqual(init.body, { ...submitted, platform: submitted.platform || 'web' });
        return Response.json({ ...requestReply, platform: submitted.platform || 'web',
          backchannelLogoutUri: submitted.backchannelLogoutUri || null,
          originVerificationHost: `_accesslobby-verify.${new URL(submitted.redirectUri!).hostname}` });
      } });
    assert.equal(response.headers.get('location'), `${origin}/apps/manage?notice=requested`);
  }
});

test('a new app request carries the owner’s short description and confirms the one saved', async () => {
  const send = async (typed: string, reply: object) => {
    let sent: unknown;
    const response = await handleApplicationGrantAction(new Request(origin + '/apps/action', { method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ intent: 'request', ...fields, description: typed }) }), origin, { hasSession: async () => true,
      api: async (_path, init) => { sent = init.body; return Response.json(reply, { status: 'error' in reply ? 400 : 201 }); } });
    return { sent, notice: new URL(response.headers.get('location')!).searchParams.get('notice') };
  };
  const description = 'Order lunch from places near you.';
  assert.deepEqual(await send(' Order lunch\r\nfrom places near you. ', { ...requestReply, description }), { sent: { ...fields, description }, notice: 'requested' });
  assert.equal((await send(description, requestReply)).notice, 'identity_unavailable', 'a missing description is not reported as saved');
  assert.equal((await send(description, { ...requestReply, description: 'Something else entirely.' })).notice, 'identity_unavailable');
  assert.equal((await send('', { error: 'invalid_application_description' })).notice, 'invalid_application_description');
});

test('registering for an organization sends its ID and needs the same organization in the reply (OWN-001)', async () => {
  const organizationId = '5a1e7d3c-2b4f-4c6d-8e9f-0a1b2c3d4e5f';
  const send = (owner: string, reply: object) => {
    const bodies: unknown[] = [];
    return handleApplicationGrantAction(new Request(origin + '/apps/action', { method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ intent: 'request', owner, ...fields }) }), origin, {
      hasSession: async () => true, api: async (_path, init) => { bodies.push(init?.body); return Response.json(reply); },
    }).then(response => ({ location: response.headers.get('location'), status: response.status, bodies }));
  };
  const owned = await send(organizationId.toUpperCase(), { ...requestReply, organizationId });
  assert.equal(owned.location, `${origin}/apps/manage?notice=requested`);
  assert.equal((owned.bodies[0] as { organizationId?: string }).organizationId, organizationId);
  // A personal reply to an organization request, or the reverse, is not success.
  assert.equal((await send(organizationId, { ...requestReply, organizationId: null })).location, `${origin}/apps/manage?notice=identity_unavailable`);
  assert.equal((await send('me', { ...requestReply, organizationId })).location, `${origin}/apps/manage?notice=identity_unavailable`);
  const personal = await send('me', { ...requestReply, organizationId: null });
  assert.equal(personal.location, `${origin}/apps/manage?notice=requested`);
  assert.equal(Object.hasOwn(personal.bodies[0] as object, 'organizationId'), false);
  assert.equal((await send('not-an-id', requestReply)).status, 400);
});
