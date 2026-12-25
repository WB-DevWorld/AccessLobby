import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleCompanyOfferAction, organizationInstallationsContract, parseCompanyOffers } from '../lib/company-offers';

const app = '7c0d3b1e-5f43-4d0a-9a49-3a57f1b0c111', org = '1f2e3d4c-5b6a-4789-8abc-def012345678', inst = '2b3c4d5e-6f70-4a81-9b92-a3b4c5d6e7f8';
const origin = 'https://accesslobby.example.test';
const offer = { id: inst, applicationId: app, clientId: 'studio', applicationName: 'Studio', organizationId: org, organizationName: 'Harbour Clinic',
  publisherOrganizationId: app, publisherName: 'Studio Ltd', state: 'offered', revision: '1', offeredAt: '2026-12-24T10:00:00Z',
  expiresAt: '2027-01-07T10:00:00Z', workspaceBindingRef: null, decidedAt: null, endedAt: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const post = (fields: [string, string][], from = origin) => new Request(`${origin}/apps/manage/${app}/companies/action`, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const location = (response: Response) => { const url = new URL(response.headers.get('location')!); return url.pathname + url.search; };

test('the companies list is read against its contract and this app only (INST-001)', () => {
  assert.equal(parseCompanyOffers({ contract: organizationInstallationsContract, applicationId: app, installations: [offer] }, app)![0]!.organizationName, 'Harbour Clinic');
  assert.equal(parseCompanyOffers({ contract: organizationInstallationsContract, applicationId: app, installations: [{ ...offer, applicationId: org }] }, app), null);
  assert.equal(parseCompanyOffers({ contract: organizationInstallationsContract, applicationId: app, installations: [{ ...offer, state: 'maybe' }] }, app), null);
  assert.equal(parseCompanyOffers({ contract: 'x', applicationId: app, installations: [] }, app), null);
});

test('offering, withdrawing and ending forward only checked fields and report what really happened', async () => {
  const calls: { path: string; body?: object }[] = [];
  let reply: Response = json({ contract: organizationInstallationsContract, installation: offer });
  const deps = { hasSession: async () => true, api: async (path: string, init: { method: string; body?: object }) => { calls.push({ path, body: init.body }); return reply; } };
  const page = `/apps/manage/${app}/companies`;
  assert.equal(location(await handleCompanyOfferAction(post([['intent', 'offer'], ['organizationId', ` ${org.toUpperCase()} `]]), origin, app, deps)), `${page}?notice=offered`);
  assert.deepEqual(calls[0], { path: `/v1/applications/${app}/installations`, body: { customerOrganizationId: org } });
  assert.equal(location(await handleCompanyOfferAction(post([['intent', 'offer'], ['organizationId', 'harbour']]), origin, app, deps)), `${page}?notice=invalid`);
  assert.equal(calls.length, 1);
  reply = json({ contract: organizationInstallationsContract, installation: { ...offer, state: 'withdrawn', revision: '2' } });
  assert.equal(location(await handleCompanyOfferAction(post([['intent', 'end'], ['installationId', inst], ['revision', '1']]), origin, app, deps)), `${page}?notice=withdrawn`);
  assert.deepEqual(calls[1], { path: `/v1/organization-installations/${inst}/end`, body: { expectedRevision: '1' } });
  reply = json({ error: 'installation_exists' }, 409);
  assert.equal(location(await handleCompanyOfferAction(post([['intent', 'offer'], ['organizationId', org]]), origin, app, deps)), `${page}?notice=installation_exists`);
  reply = json({ contract: organizationInstallationsContract, installation: { ...offer, state: 'offered' } });
  assert.equal(location(await handleCompanyOfferAction(post([['intent', 'end'], ['installationId', inst], ['revision', '1']]), origin, app, deps)), `${page}?notice=unavailable`,
    'An answer that does not show the change is never reported as done');
  assert.equal((await handleCompanyOfferAction(post([['intent', 'offer'], ['organizationId', org]], 'https://evil.example'), origin, app, deps)).status, 403);
  assert.equal((await handleCompanyOfferAction(post([['intent', 'offer'], ['organizationId', org], ['extra', '1']]), origin, app, deps)).status, 400);
});
