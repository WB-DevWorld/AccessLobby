#!/usr/bin/env node
/** Real production UI + native POST handlers; synthetic, loopback-only identity API.
 * This verifies presentation/transport, not live IAM or staging acceptance. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// CI installs a pinned axe-core outside the workspace (the release lockfile must
// match the rehearsed previous release) and passes it here. In CI the WCAG check
// is mandatory; locally it runs whenever UI_AXE_SOURCE is set.
const axeSource = process.env.UI_AXE_SOURCE;
if (process.env.CI && !axeSource) throw new Error('UI_AXE_SOURCE is required in CI so the WCAG check cannot be skipped');
const web = resolve(root, 'apps/web');
const requireWeb = createRequire(resolve(web, 'package.json'));
const { EncryptJWT } = await import(pathToFileURL(requireWeb.resolve('jose')).href);
const origin = 'http://127.0.0.1:3321', apiOrigin = 'http://127.0.0.1:3213';
const personId = '11111111-1111-4111-8111-111111111111';
const otherId = '44444444-4444-4444-8444-444444444444';
const organizationId = '22222222-2222-4222-8222-222222222222';
const appId = '55555555-5555-4555-8555-555555555555';
const unitIds = [1, 2, 3].map(n => `7000000${n}-0000-4000-8000-000000000000`), structure = `/organizations/${organizationId}/structure`;
const installationId = '66666666-6666-4666-8666-666666666666', offerId = '77777777-7777-4777-8777-777777777777';
const key = Buffer.alloc(32, 32);
const agentId = '77777777-7777-4777-8777-777777777777';
const permissionId = '88888888-8888-4888-8888-888888888888', personAgentsContract = 'accesslobby.person-agents.v0.1';
const agentPermission = { id: permissionId, agent: { id: agentId, name: 'Weekly report writer', organizationName: 'Sample organization' }, application: { clientId: 'connected-sample-app', name: 'Connected sample app' },
  access: 'read', allowedAt: '2026-12-20T10:00:00.000Z', expiresAt: '2027-01-20T10:00:00.000Z', endedAt: null, endReason: null, state: 'allowed' };
const endedAgentPermission = { ...agentPermission, id: '99999999-9999-4999-8999-999999999998', access: 'write', endedAt: '2026-12-20T10:00:00.000Z', endReason: 'replaced', state: 'ended' };
const personAgent = { contract: personAgentsContract, agent: { id: agentId, name: 'Weekly report writer', purpose: 'Reads sales figures and writes the weekly report for the team.', organizationName: 'Sample organization', mine: false,
  expiresAt: '2027-03-01T00:00:00.000Z', working: true }, applications: [{ id: appId, clientId: 'connected-sample-app', name: 'Connected sample app', access: 'write' }], permissions: [agentPermission, endedAgentPermission],
  changes: [{ id: '66666666-6666-4666-8666-666666666661', agent: { id: agentId, name: 'Weekly report writer' }, application: { name: 'Connected sample app' }, summary: 'Move the team meeting of 3 January to 4 January at 10:00.', requestedAt: '2026-12-24T10:00:00.000Z', answerBy: '2026-12-25T10:00:00.000Z', useBy: null, state: 'waiting' },
    { id: '66666666-6666-4666-8666-666666666662', agent: { id: agentId, name: 'Weekly report writer' }, application: { name: 'Connected sample app' }, summary: 'Delete the draft report of week 50.', requestedAt: '2026-12-23T10:00:00.000Z', answerBy: '2026-12-24T10:00:00.000Z', useBy: null, state: 'refused' }] };
const machineAccess = (state = 'requested') => ({ contract: 'accesslobby.application-machine-access.v0.1', application: { id: appId, name: 'Owned sample app' }, truncated: false, services: [
  { id: permissionId, kind: 'service', name: 'Nightly order copy', purpose: 'Copies new orders to accounting every night.', organization: { id: otherId, name: 'Accounting partner' }, requestedAccess: 'write', serviceWorking: true,
    requestedAt: '2026-12-20T10:00:00.000Z', decidedAt: null, endedAt: null, state, ...(state === 'allowed' ? { access: 'read', expiresAt: '2027-03-20T10:00:00.000Z' } : { access: null, expiresAt: null }) },
  { id: offerId, kind: 'ai_agent', name: 'Stock helper', purpose: 'Answers staff questions about stock.', organization: { id: otherId, name: 'Accounting partner' }, requestedAccess: 'read', serviceWorking: false,
    requestedAt: '2026-12-01T10:00:00.000Z', decidedAt: '2026-12-02T10:00:00.000Z', endedAt: null, state: 'allowed', access: 'read', expiresAt: '2027-03-02T10:00:00.000Z' }] });
const agent = (over = {}) => ({ id: agentId, kind: 'ai_agent', name: 'Weekly report writer', purpose: 'Reads sales figures and writes the weekly report for the team.',
  owner: { type: 'organization', id: organizationId, name: 'Sample organization' }, responsiblePersonId: otherId, state: 'approved', version: 3,
  createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-03-01T00:00:00.000Z', decidedAt: '2026-12-01T00:00:00.000Z', stoppedAt: null,
  applications: [{ id: appId, name: 'Owned sample app', access: 'read', available: true }],
  otherApplications: [{ id: permissionId, clientId: 'shop-orders', name: 'Orders of another shop', access: 'read', state: 'allowed', expiresAt: '2027-02-01T10:00:00.000Z' }],
  requestsApps: true,
  signIn: { clientId: `machine-${agentId}`, status: 'ready', keyId: 'k'.repeat(43), problem: null }, ...over });
const sharingContract = 'accesslobby.sharing-permissions.v0.1', sharingApp = '99999999-9999-4999-8999-999999999999', sharingUrl = `/apps/sharing/${sharingApp}/orders`;
const sharingScreen = { contract: sharingContract, applicationId: sharingApp, purposeCode: 'orders', company: 'Outside Shop Ltd', app: 'Outside sample shop', requestId: otherId, language: 'en',
  wording: ['Outside Shop Ltd asks for your permission for Outside sample shop (shop.example.test).', 'Purpose, in the company’s words: Send you news about your own orders.',
    'It receives a private ID made only for it. This ID does not show who you are in other companies’ apps.',
    'It also asks for: Your name (optional: you can sign in without it); Your email address (needed to use this app).',
    'AccessLobby asks you again about these after 365 days, or after 180 days without use.', 'You can stop this at any time in your AccessLobby account.', 'This is not permission for marketing.'].join('\n'),
  privacyNoticeUrl: 'https://shop.example.test/privacy', wordingHash: 'a'.repeat(64), name: 'optional', email: 'needed', work: 'optional', organizations: [{ id: organizationId, name: 'Sample organization', role: 'owner' }], state: 'not_asked' };
const sharingItem = { applicationId: sharingApp, app: 'Outside sample shop', company: 'Outside Shop Ltd', purposeCode: 'orders', purpose: 'Send you news about your own orders.',
  name: false, email: true, organization: null, state: 'allowed', decidedAt: '2026-12-01T10:00:00.000Z', askAgainAt: '2027-12-01T10:00:00.000Z', privacyContact: 'privacy@shop.example.test', deleteBy: null, deletedAt: null };
const companyUrl = `/organizations/${organizationId}/outside-apps`, companyContract = 'accesslobby.company-checks.v0.1';
const companyCheck = { id: otherId, legalName: 'Outside Shop Ltd', website: 'shop.example.test', websiteProven: true, privacyNoticeUrl: 'https://shop.example.test/privacy', privacyContact: 'privacy@shop.example.test', submittedAt: '2026-12-01T10:00:00.000Z' };
const appRequest = { id: otherId, purposeCode: 'orders', version: 1, purpose: 'Send you news about your own orders.', name: 'optional', email: 'needed', work: 'optional' };
const stoppedUrl = `${companyUrl}/stopped`, stopsContract = 'accesslobby.sharing-stops.v0.3', stop = { applicationId: sharingApp, app: 'Outside sample shop', purposeCode: 'orders', version: 1, organizationAnswer: 0, stay: null, subject: `alx_${'a'.repeat(43)}`,
  stoppedAt: '2026-11-01T10:00:00.000Z', deleteBy: '2026-12-01T10:00:00.000Z', overdue: true, everything: true, name: false, email: true, work: false };
const workUrl = `/organizations/${organizationId}/work-apps`, workContract = 'accesslobby.organization-sharing.v0.1', workApp = { installationId: agentId, revision: '2', state: 'confirmed', applicationId: sharingApp, app: 'Outside sample shop', company: 'Outside Shop Ltd',
  privacyNoticeUrl: 'https://shop.example.test/privacy', companyChecked: true, offerEndsAt: null, requests: [{ requestId: otherId, purposeCode: 'orders', wording: 'Outside Shop Ltd asks Sample organization to allow Outside sample shop to receive work details.\nYou can stop this at any time.', wordingHash: 'b'.repeat(64), choice: 'not_asked' }] };
let checkEnds = '2099-12-01T10:00:00.000Z';
const companyPage = started => ({ contract: companyContract, stops: { open: started ? 2 : 0, overdue: started ? 1 : 0 }, organization: { id: organizationId, name: 'Sample organization' }, state: started ? 'complete' : 'not_started', latest: started ? { ...companyCheck, status: 'approved', confirmBy: checkEnds } : null,
  approved: started ? { ...companyCheck, status: 'approved', confirmBy: checkEnds } : null, terms: { version: 'draft-1', lines: ['We use what AccessLobby gives us only for the purpose each person allowed.', 'We report a data breach to AccessLobby within 24 hours.'] },
  applications: started ? [{ id: sharingApp, name: 'Outside sample shop', provenHost: 'shop.example.test', requests: [{ ...appRequest, status: 'requested' }] }] : [] });
const outsideApps = [['offered', []], ['accepted', []], ['accepted', ['company_check', 'domain_proof']], ['active', []]].map(([state, missing], n) => ({ id: `${sharingApp.slice(0, -1)}${n}`, name: `Sample app ${n + 1}`, version: '3',
  organization: { id: organizationId, name: 'Sample organization' }, state, reviewed: true, missing }));
let ownName = null;
// BILL-001: example amounts, not real prices.
const billingPlan = { id: '51111111-1111-4111-8111-111111111111', name: 'Sample plan', currency: 'GHS', amountMinor: 12_345, period: 'month', includedPeople: 25 };
const billingInvoices = [['52222222-2222-4222-8222-222222222222', 'AL-000002', 'open', true], ['53333333-3333-4333-8333-333333333333', 'AL-000001', 'paid', false]].map(([id, number, status, overdue]) => ({
  id, number, status, overdue, organizationName: 'Sample organization', planName: 'Sample plan', currency: 'GHS', amountMinor: 12_345, periodStart: '2026-12-01', periodEnd: '2027-01-01',
  issuedAt: '2026-12-01T10:00:00.000Z', dueOn: '2026-12-15', settledAt: status === 'paid' ? '2026-12-05T10:00:00.000Z' : null, paymentReference: status === 'paid' ? 'sample-payment-1' : null }));
let agentStopped = false, operatorAgents = false, operatorOpens = false, operatorBilling = false;
const currentAgent = () => agentStopped ? agent({ state: 'stopped', stoppedAt: '2026-12-02T00:00:00.000Z' }) : agent();
const mutations = [], pageWeights = [], failures = [], consoleErrors = [];
// OWN-005: one app leaving the organization, one offered to this person; both closed unless a check opens them.
const moveId = '77777777-7777-4777-8777-777777777771', offerMoveId = '77777777-7777-4777-8777-777777777772', moveTo = '33333333-3333-4333-8333-333333333333';
let leavingMove = null, offeredMove = null, moveRecent = false;
const appMove = (id, to, youCan) => ({ id, application: { id: appId, name: 'Owned sample app', clientId: 'owned-sample-app' },
  from: { organizationId, name: 'Sample organization' }, to, requestedBy: otherId, requestedByName: 'Kofi Boateng', secondOwner: { agreedBy: null },
  acceptedBy: null, status: 'agreeing', createdAt: '2027-01-02T10:00:00.000Z', expiresAt: '2099-01-09T10:00:00.000Z', completesAt: null, closedAt: null, youCan });
const askerId = '55555555-6666-4555-8555-555555555555';
let entryState = 'can_ask';
const entryQuestion = () => ({ contract: 'accesslobby.entry-request.v0.1', application: { clientId: 'stock-room', name: 'Stock room' }, personId: askerId, state: entryState,
  ...(entryState === 'waiting' ? { name: 'Ama Mensah with a longer family name', requestedAt: '2026-12-26T12:00:00.000Z' } : {}),
  ...(entryState === 'declined' ? { askAgainAt: '2099-01-01T00:00:00.000Z' } : {}), ...(entryState === 'open' ? { launchUrl: 'https://stock.example.test/' } : {}) });
const requestEmail = { on: false, sending: true, failed: false };
const applicationRequests = () => ({ contract: 'accesslobby.application-requests.v0.1', truncated: false,
  applications: empty ? [] : [{ id: appId, name: ownedApp.name, people: 2, services: 1, oldestAt: recordedAt },
    { id: otherId, name: 'Stock room with a much longer name', people: 1, services: 0, oldestAt: recordedAt }],
  email: { available: true, sending: requestEmail.sending, address: requestEmail.on ? 'ama.mensah.with-a-long-address@example.test' : null, failedAt: requestEmail.failed ? recordedAt : null } });
let identityDelay = 0, sectionDelay = 0, operatorRecords = 0, unavailable = false, sectionsUnavailable = false, empty = false, manyConnections = false, membership = true, organizationRole = 'owner';
let grantStatus = 'active', directoryOpen = true, emailDelivery = 'on', staffImport = 'on', sameName = false, adminStaffStatus = 'off';
let organizationDecisions = []; // ORG-003: the newest first.
let organizationChoice = { organizationId: null, version: 0 };
// ORG-005: null is the usual list; otherwise the person's organizations as they make them.
let choiceOrganizations = null;
const invitationId = '77777777-7777-4777-8777-777777777777';
const organizationFacts = { organizationType: 'business', typeStatus: 'self_described', businessCategory: 'Hardware retail', createdAt: '2026-11-01T09:00:00.000Z' };
// REC-001 fixtures: synthetic values only.
const recoveryKey = Array(8).fill('0000').join('-'), recoveryId = '77777777-7777-4777-8777-777777777777';
// REG-002: a second session whose token carries a name, and an account made today.
const namedToken = `ui.${Buffer.from(JSON.stringify({ name: 'Ama Mensah', email: 'ama@example.test', sub: 'ui-named', sid: 'ui-named-session' })).toString('base64url')}.test`;
let newAccount = false;
// MRG-001: a person joins two accounts of their own, and an owner sees it.
let merge = null, ownerMerges = [], mergeRecent = true, mergeOpen = true;
const mergeId = '88888888-8888-4888-8888-888888888888', mergeCode = 'M'.repeat(43), mergeSoon = new Date(Date.now() + 1500_000).toISOString(), mergeLater = new Date(Date.now() + 7 * 864e5).toISOString();
const mergeParts = (more = {}) => ({ apps: [{ clientId: 'notes', name: 'Notes', lastUsedAt: '2026-12-01T00:00:00.000Z' }, { clientId: 'stock-room', name: 'Stock room for every branch', lastUsedAt: '2026-11-01T00:00:00.000Z' }],
  organizations: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Sample organization', role: 'owner', keptRole: 'member', higherRole: 'needs_owner' }, { id: '22222222-2222-4222-8222-222222222223', name: 'Second organization', role: 'member', keptRole: null, higherRole: null }],
  ownedApps: [{ id: '55555555-5555-4555-8555-555555555555', name: 'Owned sample app' }], runningServices: [], ...more });
const mergeView = (status, more = {}) => ({ id: mergeId, status, closing: ['proving', 'joined'].includes(status) ? null : 'other', startedHere: true, otherEmail: status === 'proving' ? null : 'k•••@example.test', proofEndsAt: mergeSoon,
  confirmedAt: null, waitEndsAt: ['waiting', 'merged', 'undone'].includes(status) ? mergeLater : null, mergedAt: null, undoUntil: ['merged', 'undone'].includes(status) ? mergeLater : null,
  endedAt: ['stopped', 'undone'].includes(status) ? '2026-12-20T10:00:00.000Z' : null, endReason: status === 'stopped' ? 'account_stopped' : null,
  ...(status === 'joined' ? { closeThis: mergeParts({ runningServices: [{ id: mergeId, name: 'Night report' }] }), closeOther: mergeParts() } : status === 'waiting' ? { moving: mergeParts() } : {}), ...more });
const mergeState = () => ({ contract: 'accesslobby.account-merge.v0.1', available: mergeOpen, recentSignIn: mergeRecent, policy: { objectDays: 7, undoDays: 30, sittingMinutes: 30 }, merge });
let savedKey = false, recoveryOpen = false, recoveryReview = false, operatorWaiting = null;
let ownerChange = null, waitingChanges = null;
// OWN-003 and OWN-004 fixtures: a request for a new owner, what the person's pages say about it, and an administrator who is leaving.
let ownerRequest = null, ownerNews = null, ownerTwoStep = true, ownerReview = false, managersNeeded = null, secondOwner = null, ownersFrozen = false, leavesFrom = null;
const ownerPolicy = { administratorDays: 30, proofDays: 30, waitDays: 30, approvals: 2, undoDays: 30 };
const ownerFacts = (over = {}) => ({ id: '77777777-7777-4777-8777-777777777778', status: 'proof', proof: { kind: 'website', target: 'orders.shop-of-accra.com' }, askedBy: personId,
  requestedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2030-01-01T00:00:00.000Z', codeSentAt: null, provenAt: null, notifiedAt: null, waitEndsAt: null, completedAt: null, undoUntil: null, closedAt: null, ...over });
const ownerRequestAnswer = (more = {}) => ({ contract: 'accesslobby.owner-request.v0.1', organizationId, viewerRole: organizationRole, policy: ownerPolicy, twoStepConfirmed: ownerTwoStep,
  canAskFrom: organizationRole === 'administrator' ? '2026-11-01T00:00:00.000Z' : null,
  proofs: organizationRole === 'administrator' && !ownerRequest ? { websites: [{ applicationId: appId, name: 'Owned sample app', host: 'orders.shop-of-accra.com' }], contacts: ['billing'] } : null,
  request: ownerRequest, ...more });
// LEG-003: null = nothing published, otherwise the account's answer to version 2.0.
let terms = null, termsPublished = null;
const termsVersion = (version, changes) => ({ version, termsUrl: 'https://legal.example.com/terms', privacyUrl: 'https://legal.example.com/privacy', changes, publishedAt: '2026-12-20T10:00:00.000Z' });
const accountTerms = () => ({ contract: 'accesslobby.terms-acceptance.v0.1', current: terms ? termsVersion('2.0', 'We explain how long we keep sign-in history, and how to ask for its deletion.') : null, acceptedAt: terms === 'accepted' ? '2026-12-21T10:00:00.000Z' : null,
  accepted: !terms ? [] : [...(terms === 'accepted' ? [{ version: '2.0', termsUrl: 'https://legal.example.com/terms', acceptedAt: '2026-12-21T10:00:00.000Z' }] : []), { version: '1.0', termsUrl: 'https://legal.example.com/terms-1', acceptedAt: '2026-11-01T10:00:00.000Z' }] });
const adminTerms = () => ({ contract: 'accesslobby.admin-terms-versions.v0.1', canManage: true, pagesReady: termsPublished !== 'drafts', versions: Array.isArray(termsPublished) ? termsPublished : [] });
const recoveryPolicy = { approvals: 2, waitDays: 7 };
const recoveryView = (status = 'requested') => ({ id: recoveryId, status, requestedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2030-01-01T00:00:00.000Z',
  waitEndsAt: null, closedAt: status === 'cancelled' ? '2026-12-02T00:00:00.000Z' : null });
const recoveryState = (status) => ({ contract: 'accesslobby.account-recovery.v0.1', policy: recoveryPolicy, recentSignIn: true,
  key: savedKey ? { createdAt: '2026-12-01T00:00:00.000Z' } : null, request: recoveryOpen ? recoveryView() : status ? recoveryView(status) : null });
const staffKey = `alsi_${'k'.repeat(43)}`;
const recordedAt = '2026-12-01T00:00:00.000Z';
const ownedApp = { id: appId, name: 'Owned sample app', clientId: 'owned-sample-app', platform: 'web',
  status: 'active', visibility: 'hidden', admission: 'grant_required', createdAt: recordedAt, organization: null };
const apps = Array.from({ length: 8 }, (_, i) => ({ id: `60000000-0000-4000-8000-00000000000${i}`, name: `Sample app ${i + 1}`, admission: i % 2 ? 'grant_required' : 'authenticated_open',
  ...(i === 0 || i === 2 ? { launchUrl: `https://app${i}.shop.com/` } : {}) }));
const changeFrom = { redirectUri: 'https://app.shop.com/accesslobby/callback', logoutUri: 'https://app.shop.com/', backchannelLogoutUri: null, admission: 'authenticated_open' };
const appChange = (over = {}) => ({ id: otherId, status: 'requested', revision: 1, requestedAt: '2026-12-25T10:00:00.000Z', note: 'We are moving the shop to its own domain.',
  from: changeFrom, to: { ...changeFrom, redirectUri: 'https://orders.shop-of-accra.com/accesslobby/callback', logoutUri: 'https://orders.shop-of-accra.com/' },
  proof: { host: '_accesslobby.orders.shop-of-accra.com', value: `accesslobby-verification=${'k'.repeat(43)}`, checkedAt: null },
  reviewedAt: null, reviewNote: null, problem: null, closedAt: null, ...over });
const publicApps = [
  { clientId: 'lunch-finder', name: 'Lunch finder', description: 'Order lunch from places near you and pay when it arrives.', category: 'food', signupOpen: true, logo: false, launchUrl: 'https://lunch.example.org/' },
  { clientId: 'shop-ledger', name: 'Shop ledger with a longer name for small businesses', category: 'business', signupOpen: false, logo: false, launchUrl: null,
    description: 'Record sales, purchases and what customers owe. Share the books with your accountant, and see at the end of each day what came in, what went out and which bills are due this week.' },
];
// DIR-005: pictures are drawn here, so the repository holds no image files.
const drawnPng = (width, height, tint) => {
  const row = Buffer.alloc(1 + width * 3), rows = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) row.set(tint.map(part => Math.round(part * (.55 + .45 * (Math.floor(x / 80) + Math.floor(y / 80)) % 2 / 2))), 1 + x * 3);
    rows.push(Buffer.from(row));
  }
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};
const pictures = [['99999999-9999-4999-8999-999999999991', 1200, 750, [40, 120, 90], 'The list of kitchens nearby, with a photo and a price for each dish'],
  ['99999999-9999-4999-8999-999999999992', 600, 1200, [70, 90, 160], 'An order on a phone, showing the time that lunch arrives']]
  .map(([id, width, height, tint, description]) => ({ id, width, height, description, png: drawnPng(width, height, tint) }));
const pictureView = ({ id, width, height, description }) => ({ id, width, height, description });
const ownPictures = { items: [], blocked: false };
const aiText = 'Lunch finder shows kitchens within two kilometres. People choose a dish and a delivery time, and the kitchen confirms each order itself.\n\nIt takes orders until noon on working days. Offices can order for a whole team at once.';
const aiSources = [{ url: 'https://lunch.example.org/about', title: 'About Lunch finder' }, { url: 'https://news.example.net/a-very-long-address-for-a-page/lunch', title: 'Lunch apps in three cities compared by people who work there' }];
const listing = { description: null, category: null, listed: false, version: 0 };
const long = { text: null, origin: null, sources: [], version: 0 };
const listingAnswer = () => ({ contract: 'accesslobby.application-listing.v0.1',
  application: { id: appId, name: 'Owned sample app', status: 'active' }, canChange: true, listing: { description: listing.description, category: listing.category, listed: listing.listed,
    shown: listing.listed, openToEveryone: directoryOpen, block: null, version: String(listing.version), changedAt: listing.version ? recordedAt : null, changedAutomatically: false },
  pictures: { items: ownPictures.items.map(pictureView), limit: 4, blocked: ownPictures.blocked },
  longDescription: { ...long, version: String(long.version), changedAt: long.version ? recordedAt : null, aiAvailable: true, waiting: long.origin === null && listing.listed } });
// DIR-004: a listed organization and its app; the page shows both kinds from one answer.
const kitchenId = '88888888-8888-4888-8888-888888888888';
const publicOrganizations = [{ id: kitchenId, name: 'Mensah Kitchens and catering for schools and offices', organizationType: 'business', businessCategory: 'Catering',
  description: 'We cook lunch for offices and schools, and deliver it before noon on working days.' }];
const organizationListing = { description: null, listed: false, version: 0 };
// INS-003: totals of the directory, and what the website asked the API to count.
const pageViews = [];
// SPD-001: what the website passed on about the speed of a visit.
const speedVisits = [];
const visibility = (current, previous) => ({ periodDays: 28, minimum: 5, since: '2026-11-20',
  ...Object.fromEntries(Object.entries({ current, previous }).map(([key, totals]) => [key, totals && Object.fromEntries(['browsed', 'found', 'opened'].map((name, index) => [name, { value: totals[index] }]))])) });
const organizationListingAnswer = () => ({ contract: 'accesslobby.organization-listing.v0.1', organizationId, canChange: organizationRole === 'owner',
  listing: { publicId: organizationListing.version ? kitchenId : null, description: organizationListing.description, listed: organizationListing.listed, blocked: false,
    openToEveryone: directoryOpen, version: String(organizationListing.version), changedAt: organizationListing.version ? recordedAt : null },
  visibility: organizationListing.version ? visibility([64, 0, null], null) : null });
const appOwner = app => app.clientId === 'lunch-finder' ? { id: kitchenId, name: publicOrganizations[0].name } : null;
const directoryAnswer = url => {
  const q = url.searchParams.get('q') ?? '', kind = url.searchParams.get('kind'), category = url.searchParams.get('category');
  const group = (items, wanted) => kind && kind !== wanted ? null
    : { items: empty ? [] : items.filter(item => `${item.name} ${item.description}`.toLowerCase().includes(q.toLowerCase())), nextCursor: null };
  return { contract: 'accesslobby.directory.v0.1', query: q, kind, category,
    applications: group(publicApps.filter(app => !category || app.category === category).map(app => ({ ...app, organization: appOwner(app) })), 'apps'), organizations: group(publicOrganizations, 'organizations') };
};
const listingPaths = [`/directory/organizations/${kitchenId}`, `/organizations/${organizationId}/listing`];
const developerPaths = ['/developers', '/developers/connect', '/developers/kits', '/developers/kits/php', '/developers/kits/python', '/developers/services', '/developers/organizations', '/developers/moving', '/developers/outages', '/developers/api'];
let companyLinked = true;
const endedIssuerSessions = [];
const api = createServer(async (req, res) => {
  const requestUrl = new URL(req.url, apiOrigin);
  const json = value => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
  if (req.url === '/iam/.well-known/openid-configuration') return json({ issuer: `${apiOrigin}/iam`, authorization_endpoint: `${apiOrigin}/iam/auth`, token_endpoint: `${apiOrigin}/iam/token`, jwks_uri: `${apiOrigin}/iam/certs`, end_session_endpoint: `${apiOrigin}/iam/logout` });
  if (req.url === '/iam/account/linked-accounts/company-acme' && req.method === 'DELETE') { companyLinked = false; res.statusCode = 204; res.end(); return; }
  if (req.url === '/iam/account/linked-accounts?linked=true') return json(!companyLinked ? [] : [{ connected: true, providerAlias: 'company-acme', providerName: 'company-acme', displayName: 'Acme Ltd', linkedUsername: 'sample@acme.test', social: false }]);
  // SES-009: nobody is signed in at this issuer, so the quiet look for a sign-in comes back empty.
  if (req.url?.startsWith('/iam/auth?') && requestUrl.searchParams.get('prompt') === 'none') {
    res.writeHead(303, { location: `${origin}/auth/callback?${new URLSearchParams({ error: 'login_required', state: requestUrl.searchParams.get('state') })}` }); res.end(); return;
  }
  // ACC-001: a switch ends this browser's session here with the person's own token, then shows sign-in.
  if (req.url?.startsWith('/iam/account/sessions/') && req.method === 'DELETE') { endedIssuerSessions.push(req.url.split('/').at(-1)); res.statusCode = 204; res.end(); return; }
  if (req.url?.startsWith('/iam/auth?') && requestUrl.searchParams.get('prompt') === 'login') { res.end('Synthetic issuer sign-in page'); return; }
  if (req.url?.startsWith('/iam/logout')) { res.end('Synthetic issuer sign-out endpoint'); return; }
  if (!req.url?.startsWith('/v1/')) { res.statusCode = 404; return json({ error: 'fixture_route_missing' }); }
  if (req.url === '/v1/public/page-speed') {
    let text = ''; for await (const part of req) text += part;
    speedVisits.push({ body: JSON.parse(text), headers: Object.keys(req.headers) }); res.statusCode = 204; res.end(); return;
  }
  if (req.headers['x-accesslobby-page-view'] === '1') pageViews.push(req.url);
  const appAnswer = () => {
    const app = publicApps.find(item => requestUrl.pathname.endsWith(`/${item.clientId}`));
    if (!app) { res.statusCode = 404; return json({ error: 'application_not_found' }); }
    return json({ contract: 'accesslobby.application-directory.v0.1', application: { ...app, organization: appOwner(app),
      longDescription: app.clientId === 'lunch-finder' ? { text: aiText, writtenByAi: true, sources: aiSources } : null,
      pictures: app.clientId === 'lunch-finder' ? pictures.map(pictureView) : [],
      related: app.clientId === 'lunch-finder' ? [{ ...publicApps[1], organization: null }] : [] } });
  };
  const pictureAnswer = () => {
    const found = [...pictures, ...ownPictures.items].find(item => requestUrl.pathname.endsWith(`/${item.id}`));
    if (!found) { res.statusCode = 404; return json({ error: 'application_picture_not_found' }); }
    res.setHeader('content-type', found.type ?? 'image/png'); res.end(found.png);
  };
  const organizationAnswer = () => {
    const found = publicOrganizations.find(item => requestUrl.pathname.endsWith(`/${item.id}`));
    if (!found) { res.statusCode = 404; return json({ error: 'organization_not_found' }); }
    return json({ contract: 'accesslobby.directory.v0.1', organization: { ...found, applications: [publicApps[0]], moreApplications: false } });
  };
  if (requestUrl.pathname === '/v1/public/directory' || requestUrl.pathname.startsWith('/v1/public/directory/organizations/') || requestUrl.pathname.startsWith('/v1/public/directory/pictures/')) {
    // Anonymous by contract: the website must not send anyone's token here.
    if (unavailable || req.headers.authorization) { res.statusCode = 503; return json({ error: 'directory_unavailable' }); }
    if (!directoryOpen) { res.statusCode = 403; return json({ error: 'directory_sign_in_required' }); }
    if (requestUrl.pathname.startsWith('/v1/public/directory/pictures/')) return pictureAnswer();
    return requestUrl.pathname === '/v1/public/directory' ? json(directoryAnswer(requestUrl)) : organizationAnswer();
  }
  if (requestUrl.pathname.startsWith('/v1/public/applications/')) {
    if (unavailable || req.headers.authorization) { res.statusCode = 503; return json({ error: 'directory_unavailable' }); }
    if (!directoryOpen) { res.statusCode = 403; return json({ error: 'directory_sign_in_required' }); }
    return appAnswer();
  }
  if (req.method === 'POST' && req.url.startsWith('/v1/public/account-recovery')) {
    let data = ''; for await (const chunk of req) data += chunk;
    const body = JSON.parse(data); mutations.push({ path: req.url, method: req.method, body });
    if (body.recoveryKey !== recoveryKey) { res.statusCode = 401; return json({ error: 'recovery_key_not_accepted' }); }
    return json({ contract: 'accesslobby.public-account-recovery.v0.1', policy: recoveryPolicy, request: recoveryView(), changed: true, requestId: 'fixture' });
  }
  if (req.url === `/v1/app-support/${ownedApp.clientId}`) return json({ contract: 'accesslobby.public-application-support.v0.1', clientId: ownedApp.clientId, name: ownedApp.name, contact: 'mailto:help@shop.com' });
  if (!['Bearer ui-test-only', `Bearer ${namedToken}`].includes(req.headers.authorization)) { res.statusCode = 401; return json({ error: 'fixture_token_required' }); }
  if (req.method !== 'GET') {
    let data = ''; for await (const chunk of req) data += chunk;
    mutations.push({ path: req.url, method: req.method, body: data ? JSON.parse(data) : null });
    await new Promise(resolve => setTimeout(resolve, 350));
    if (requestUrl.pathname === `/v1/organizations/${organizationId}/leaving`) {
      leavesFrom = mutations.at(-1).body.announce ? '2099-01-15T00:00:00.000Z' : null;
      return json({ contract: 'accesslobby.organization-leaving.v0.1', organizationId, changed: true, leavesFrom });
    }
    if (requestUrl.pathname === `/v1/organizations/${organizationId}/owner-request`) {
      ownerRequest = { ...ownerFacts(), askedByYou: true, attemptsLeft: 5, dns: { host: '_accesslobby-owner.orders.shop-of-accra.com', value: `accesslobby-verify=${'k'.repeat(43)}` }, actions: ['check_website', 'withdraw'] };
      return json(ownerRequestAnswer());
    }
    if (requestUrl.pathname === `/v1/organizations/${organizationId}/owner-request/actions`) {
      const { action } = mutations.at(-1).body, now = '2026-12-02T00:00:00.000Z';
      const over = { check_website: { status: 'proven', provenAt: now, dns: null, actions: ['withdraw'] }, object: { status: 'objected', closedAt: now, actions: [] }, undo: { status: 'undone', actions: [] } }[action];
      ownerRequest = { ...ownerRequest, ...over };
      return json(ownerRequestAnswer({ action, accepted: true }));
    }
    if (requestUrl.pathname === `/v1/organizations/${organizationId}/my-name`) { ownName = mutations.at(-1).body.name; return json({ contract: 'accesslobby.organization-member-names.v0.1', organizationId, personId, name: ownName }); }
    if (req.url === '/v1/session/end' && req.method === 'POST') return json({ contract: 'accesslobby.browser-session.v0.1', ended: true });
    if (req.url.startsWith('/v1/account/merge/')) {
      const step = req.url.split('/').at(-1); merge = mergeView({ start: 'proving', join: 'joined', confirm: 'waiting', stop: 'stopped', undo: 'undone' }[step]);
      return json({ ...mergeState(), ...(step === 'start' ? { code: mergeCode } : {}), ...(step === 'undo' ? { notReturned: 0 } : {}) });
    }
    if (requestUrl.pathname === `/v1/organizations/${organizationId}/account-merges/${mergeId}`) {
      ownerMerges = mutations.at(-1).body.action === 'stop' ? [] : ownerMerges.map(item => ({ ...item, higherRole: 'agreed' }));
      return json({ contract: 'accesslobby.organization-account-merges.v0.1', organizationId, merges: ownerMerges });
    }
    if (requestUrl.pathname.startsWith('/v1/application-moves/')) {
      const { decision } = mutations.at(-1).body, closed = { status: decision === 'cancel' ? 'cancelled' : 'declined', closedAt: '2027-01-02T11:00:00.000Z', youCan: [] };
      let move;
      if (requestUrl.pathname.includes(moveId)) { move = { ...leavingMove, ...closed }; leavingMove = null; }
      else if (decision === 'accept') { move = offeredMove = { ...offeredMove, acceptedBy: personId, status: 'waiting', completesAt: '2099-01-16T10:00:00.000Z', youCan: [] }; }
      else { move = { ...offeredMove, ...closed }; offeredMove = null; }
      return json({ contract: 'accesslobby.application-moves.v0.1', move });
    }
    if (req.url === '/v1/application-requests/email') { Object.assign(requestEmail, { on: mutations.at(-1).body.on, failed: false }); return json(applicationRequests()); }
    if (req.url === '/v1/account/recovery/key') { savedKey = true; return json({ ...recoveryState(), recoveryKey }); }
    if (req.url === '/v1/account/terms') { terms = 'accepted'; return json({ ...accountTerms(), changed: true }); }
    if (req.url === '/v1/admin/terms-versions') { const { body } = mutations.at(-1); termsPublished = [{ ...termsVersion(body.version, body.changes), publishedBy: personId, reference: body.reference, people: 0 }]; return json({ ...adminTerms(), changed: true }); }
    if (req.url === '/v1/account/recovery/cancel') { savedKey = false; recoveryOpen = false; return json({ ...recoveryState('cancelled'), changed: true }); }
    if (req.url === '/v1/applications' && req.method === 'POST') {
      const body = mutations.at(-1).body;
      return json({ id: appId, clientId: body.clientId, name: body.name, description: body.description, platform: body.platform,
        visibility: body.visibility, admission: body.admission, status: 'requested',
        backchannelLogoutUri: body.backchannelLogoutUri || null,
        originVerificationHost: `_accesslobby-verify.${new URL(body.redirectUri).hostname}`,
        originVerificationValue: 'accesslobby-verify=' + 'p'.repeat(43) });
    }
    if (req.url === `/v1/applications/${appId}/listing` && req.method === 'POST') {
      const { description, category, listed } = mutations.at(-1).body;
      Object.assign(listing, { description, category, listed, version: listing.version + 1 });
      return json({ ...listingAnswer(), changed: true });
    }
    if (req.url === `/v1/applications/${appId}/pictures` && req.method === 'POST') {
      const { image, description } = mutations.at(-1).body, png = Buffer.from(image, 'base64');
      ownPictures.items.push({ id: `99999999-9999-4999-8999-99999999999${5 + ownPictures.items.length}`, width: 1600, height: 1067, description, png, type: png[0] === 0xff ? 'image/jpeg' : 'image/png' });
      return json({ ...listingAnswer(), changed: true });
    }
    if (req.url.startsWith(`/v1/applications/${appId}/pictures/`) && req.method === 'DELETE') {
      ownPictures.items = ownPictures.items.filter(item => !req.url.endsWith(item.id));
      return json({ ...listingAnswer(), changed: true });
    }
    if (req.url === `/v1/applications/${appId}/long-description` && req.method === 'POST') {
      const { action, text } = mutations.at(-1).body;
      Object.assign(long, action === 'accept' ? { origin: 'accepted' } : { text, origin: 'owner', sources: [] }, { version: long.version + 1 });
      return json({ ...listingAnswer(), changed: true });
    }
    if (req.url === `/v1/organizations/${organizationId}/listing`) {
      const { description, listed } = mutations.at(-1).body;
      Object.assign(organizationListing, { description, listed, version: organizationListing.version + 1 });
      return json({ ...organizationListingAnswer(), changed: true });
    }
    const favourite = /^\/v1\/applications\/([0-9a-f-]{36})\/favourite$/.exec(req.url);
    if (favourite) {
      const chosen = apps.find(app => app.id === favourite[1]), wanted = mutations.at(-1).body.favourite;
      if (wanted) chosen.favourite = true; else delete chosen.favourite;
      return json({ contract: 'accesslobby.application-favourite.v0.1', applicationId: chosen.id, favourite: wanted });
    }
    if (req.url === '/v1/organizations' && choiceOrganizations) {
      const { name, organizationType = null, businessCategory = null } = mutations.at(-1).body;
      choiceOrganizations.push({ id: otherId, name, role: 'owner' });
      return json({ id: otherId, name, role: 'owner', organizationType, typeStatus: 'self_described', businessCategory });
    }
    if (req.url === '/v1/account/connections/connected-sample-app/organization') {
      organizationChoice = { organizationId: mutations.at(-1).body.organizationId, version: organizationChoice.version + 1 };
      return json({ contract: 'accesslobby.organization-choice.v0.1', clientId: 'connected-sample-app', organizationId: organizationChoice.organizationId, version: organizationChoice.version, changed: true });
    }
    if (req.url === '/v1/entry-requests/stock-room/withdraw') { entryState = 'can_ask'; return json(entryQuestion()); }
    if (req.url === '/v1/entry-requests/stock-room' && req.method === 'POST') { entryState = 'waiting'; return json(entryQuestion()); }
    if (req.url === `/v1/applications/${appId}/entry-requests/${askerId}/decline`) {
      entryState = 'declined'; return json({ contract: 'accesslobby.entry-requests.v0.1', applicationId: appId, personId: askerId, declined: true });
    }
    if (req.url === `/v1/applications/${appId}/grants` && req.method === 'POST') {
      if (mutations.at(-1).body.personId === askerId) entryState = 'open';
      res.statusCode = 201;
      const body = mutations.at(-1).body;
      grantStatus = 'active';
      return json({ applicationId: appId, personId: body.personId, status: 'active', expiresAt: body.expiresAt ?? null });
    }
    if (req.url === `/v1/applications/${appId}/grants/${otherId}` && req.method === 'DELETE') {
      grantStatus = 'revoked';
      return json({ applicationId: appId, personId: otherId, status: 'revoked' });
    }
    if (/^\/v1\/organizations\/[^/]+\/members\/[^/]+\/job$/.test(req.url)) { res.statusCode = 409; return json({ error: 'stale_member_job' }); }
    if (req.url === `/v1/organizations/${organizationId}/member-changes` && req.method === 'POST') {
      const { change, people } = mutations.at(-1).body;
      return json({ contract: 'accesslobby.organization-member-changes.v0.1', organizationId, change, results: people.map(({ personId }) => ({ personId, status: 'changed' })) });
    }
    if (req.url === `/v1/sharing-permissions/${sharingApp}/orders`) return json({ contract: sharingContract, state: mutations.at(-1).body.choice, changed: true });
    if (req.url === `/v1/sharing-permissions/${sharingApp}/orders/withdrawal`) return json({ contract: sharingContract, state: 'withdrawn', changed: true });
    if (req.url === `/v1/organizations/${organizationId}/email-invitations/batch`) return json({ contract: 'accesslobby.organization-email-invitation-batch.v0.1',
      organizationId, role: 'member', created: mutations.at(-1).body.emails.length, alreadyWaiting: 0, leftOutYourself: false });
    if (req.url === `/v1/organizations/${organizationId}/staff-import/keys`) return json({ contract: 'accesslobby.staff-import.v0.1', organizationId,
      id: otherId, key: staffKey, expiresAt: '2027-12-01T00:00:00.000Z' });
    if (req.url === `/v1/admin/organizations/${organizationId}/suspension`) {
      const { status, reason, reference } = mutations.at(-1).body, version = String(organizationDecisions.length + 1);
      organizationDecisions = [{ version, status, reason, reference, changedBy: otherId, changedAt: recordedAt }, ...organizationDecisions];
      return json({ contract: 'accesslobby.organization-suspension.v0.1', changed: true, organization: { id: organizationId, status, version } });
    }
    if (req.url === `/v1/admin/organizations/${organizationId}/staff-import`) { adminStaffStatus = mutations.at(-1).body.status; return json(adminStaffImport()); }
    if (req.url.startsWith(`/v1/organizations/${organizationId}/staff-import/keys/`)) return json({ contract: 'accesslobby.staff-import.v0.1', organizationId, id: otherId, ended: true });
    if (req.url.startsWith(`/v1/organizations/${organizationId}/staff-import/people/`)) return json({ contract: 'accesslobby.staff-import.v0.1', organizationId, id: otherId, invited: true });
    if (req.url === `/v1/organizations/${organizationId}/units` && req.method === 'POST') {
      res.statusCode = 201;
      return json({ contract: 'accesslobby.organization-units.v0.1', organizationId, id: unitIds[2], revision: '1', changed: true });
    }
    if (req.url === `/v1/organizations/${organizationId}/units/${unitIds[1]}/people` && req.method === 'POST') return json({
      contract: 'accesslobby.organization-units.v0.1', organizationId, unitId: unitIds[1], change: mutations.at(-1).body.change, changed: 1 });
    if (req.url.startsWith(`/v1/organizations/${organizationId}/units/${unitIds[1]}/app-rules`) && req.method === 'POST') return json({
      contract: 'accesslobby.unit-app-rules.v0.1', organizationId, unitId: unitIds[1], id: offerId, changed: true });
    if (req.url === `/v1/machine-identities/${agentId}/stop`) {
      agentStopped = true;
      return json({ contract: 'accesslobby.machine-identities.v0.1', identity: currentAgent(), changed: true });
    }
    if (req.url === `/v1/machine-identities/${agentId}/app-requests`) return json({ contract: 'accesslobby.machine-identities.v0.1', identity: currentAgent(), changed: true });
    if (req.url === `/v1/applications/${appId}/machine-access/${permissionId}/answer`) return json({ ...machineAccess('allowed'), changed: true });
    if (req.url === `/v1/account/agents/${agentId}/permissions`) return json({ ...personAgent, permissionId });
    if (req.url === `/v1/account/agent-changes/${personAgent.changes[0].id}/answer`) return json({ contract: personAgentsContract, changeId: personAgent.changes[0].id, answer: mutations.at(-1).body.answer, changed: true });
    if (req.url === `/v1/account/agent-permissions/${permissionId}/stop`) return json({ contract: personAgentsContract, permissionId, stopped: true, changed: true });
    if (req.url === `/v1/organizations/${organizationId}/company-checks`) return json({ contract: companyContract, state: 'waiting' });
    if (req.url === `/v1/organizations/${organizationId}/sharing-stops/confirmation`) return json({ contract: stopsContract, confirmed: mutations.at(-1).body.stops.length });
    if (req.url === `/v1/organization-installations/${otherId}/confirmation`) return json({ contract: 'accesslobby.organization-installations.v0.1', installation: { state: mutations.at(-1).body.decision === 'accept' ? 'confirmed' : 'declined' } });
    if (req.url === `/v1/organizations/${organizationId}/sharing-decisions`) return json({ contract: workContract, choice: mutations.at(-1).body.choice, changed: true });
    if (req.url === `/v1/admin/company-checks/${otherId}/decision`) return json({ contract: companyContract, id: otherId, status: mutations.at(-1).body.decision, changed: true });
    if (req.url.startsWith('/v1/admin/outside-apps/')) return json({ contract: companyContract, id: req.url.split('/')[4], decision: mutations.at(-1).body.decision, version: '4' });
    if (req.url === '/v1/machine-identities') return json({ contract: 'accesslobby.machine-identities.v0.1', identity: agent({ state: 'requested', signIn: null }) });
    const member = requestUrl.pathname.match(/^\/v1\/organizations\/[^/]+\/members\/([^/]+)$/)?.[1];
    if (member && req.method === 'PATCH') return json({ personId: member, role: mutations.at(-1).body.role });
    return json({ id: organizationId });
  }
  await new Promise(resolve => setTimeout(resolve, req.url === '/v1/me' ? identityDelay : sectionDelay));
  if (operatorBilling && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['platform_owner'], capabilities: { read: true, reviewApplications: false, manageRoles: true, manageGovernanceRoles: true, manageRegistration: true } });
  if (req.url === '/v1/admin/page-speed') return json({ contract: 'accesslobby.page-speed.v0.1', periodDays: 28, minimum: 50, pages: [
    { page: '/', device: 'phone', load: { visits: 1240, within: 3000 }, reply: { visits: 900, within: 100 }, shift: { visits: 1240, within: 10 } },
    { page: '/organizations/:id', device: 'computer', load: { visits: 64, within: null }, reply: null, shift: { visits: 64, within: 250 } }] });
  if (operatorBilling && req.url === '/v1/admin/billing') return json({ contract: 'accesslobby.admin-billing.v0.1', plans: [billingPlan], invoices: billingInvoices,
    customers: [{ organizationId, organizationName: 'Sample organization', people: 27, plan: billingPlan }] });
  if (req.url === `/v1/organizations/${organizationId}/billing`) return json({ contract: 'accesslobby.billing.v0.1', organizationId, plan: billingPlan, people: 27, invoices: billingInvoices });
  if (operatorAgents && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['application_reviewer', ...(operatorOpens ? ['application_operator'] : [])],
    capabilities: { read: true, reviewApplications: true, activateApplications: operatorOpens, manageRegistration: operatorOpens } });
  if (operatorAgents && req.url === '/v1/admin/company-checks') return json({ contract: companyContract, truncated: false, apps: outsideApps, overdue: [{ organization: { id: organizationId, name: 'Sample organization' }, waiting: 1, oldestDeleteBy: stop.deleteBy }], ending: [{ organization: { id: otherId, name: 'Second sample company' }, confirmBy: '2027-01-15T10:00:00.000Z' }],
    checks: [{ ...companyCheck, status: 'requested', confirmBy: null, organization: { id: organizationId, name: 'Sample organization' } }],
    requests: [{ ...appRequest, application: { id: sharingApp, name: 'Outside sample shop' }, organization: { id: organizationId, name: 'Sample organization' }, neededReason: 'We send the news by email.', companyChecked: false }] });
  if (operatorAgents && requestUrl.pathname === '/v1/admin/machine-identities') return json({ contract: 'accesslobby.admin-machine-identities.v0.1', status: 'requested', nextCursor: null,
    identities: [{ ...agent({ state: 'requested', signIn: null }), createdBy: otherId, approvable: true, decisionReference: null }] });
  if (termsPublished && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['application_operator'], capabilities: { read: true, reviewApplications: false, activateApplications: true, manageRegistration: true } });
  if (waitingChanges && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['application_reviewer'], capabilities: { read: true, reviewApplications: true, managePeople: false } });
  if (waitingChanges && req.url === '/v1/admin/application-changes') return json({ contract: 'accesslobby.admin-application-changes.v0.1', truncated: false, changes: waitingChanges });
  if (!operatorRecords && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['identity_operator'], capabilities: { read: true, reviewApplications: false, managePeople: true } });
  const suspended = organizationDecisions[0]?.status === 'suspended';
  if (req.url === `/v1/admin/organizations/${organizationId}/suspension`) return json({ contract: 'accesslobby.organization-suspension.v0.1',
    organization: { id: organizationId, name: 'Sample organization', status: suspended ? 'suspended' : 'active', version: organizationDecisions[0]?.version ?? '0' },
    reach: { members: 12, installations: 3, services: 1, applications: 1 }, activeApplications: [{ id: appId, name: 'Sample app' }], changes: organizationDecisions, permission: 'allowed' });
  // OWN-006: frozen until there is a second owner.
  if (ownersFrozen && requestUrl.pathname === `/v1/organizations/${organizationId}/standing`) return json({ contract: 'accesslobby.organization-standing.v0.1',
    organization: { id: organizationId, name: 'Sample organization', role: organizationRole, status: 'suspended', since: recordedAt, reason: null,
      frozen: { candidates: organizationRole === 'owner' ? [{ personId: otherId, role: 'administrator', name: 'Ama Mensah' }, { personId: appId, role: 'member', name: null }] : [] } } });
  if (ownersFrozen && requestUrl.pathname === `/v1/organizations/${organizationId}/overview`) { res.statusCode = 404; return json({ error: 'organization_not_found' }); }
  if (ownersFrozen && req.url === '/v1/contexts') return json({ person: { id: personId }, contexts: [{ type: 'personal' }], invitations: [],
    suspendedOrganizations: [{ id: organizationId, name: 'Sample organization', role: organizationRole, since: recordedAt, frozen: true }] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/standing`) return json({ contract: 'accesslobby.organization-standing.v0.1',
    organization: { id: organizationId, name: 'Sample organization', role: organizationRole, status: suspended ? 'suspended' : 'active', since: suspended ? recordedAt : null, reason: suspended ? organizationDecisions[0].reason : null } });
  if (suspended && requestUrl.pathname === `/v1/organizations/${organizationId}/overview`) { res.statusCode = 404; return json({ error: 'organization_not_found' }); }
  if (suspended && req.url === '/v1/contexts') return json({ person: { id: personId }, contexts: [{ type: 'personal' }], invitations: [],
    suspendedOrganizations: [{ id: organizationId, name: 'Sample organization', role: 'owner', since: recordedAt }] });
  if (!operatorRecords && req.url === `/v1/admin/organizations/${organizationId}/staff-import`) return json(adminStaffImport());
  if (recoveryReview && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['identity_operator'], capabilities: { read: true, reviewApplications: false, managePeople: true } });
  if (recoveryReview && requestUrl.pathname === '/v1/admin/recovery-requests') return json({ contract: 'accesslobby.admin-recovery-requests.v0.1', status: 'open', canManage: true,
    policy: recoveryPolicy, nextCursor: null, requests: ['requested', 'waiting', 'approved'].map((status, index) => ({ ...recoveryView(status), id: recoveryId.replace(/7$/, String(index)),
      waitEndsAt: index ? '2026-12-08T00:00:00.000Z' : null, personId: otherId, personStatus: 'active', protectedOperator: false, signInIds: ['99999999-9999-4999-8999-999999999999'], keySavedAt: '2026-11-01T00:00:00.000Z',
      notifiedAt: index ? '2026-12-01T00:00:00.000Z' : null, approvals: index === 2 ? [{ by: personId, at: '2026-12-09T00:00:00.000Z', reference: 'ticket:sample-1' }] : [],
      approvedByYou: index === 2, closedBy: null, reference: null })) });
  if (ownerReview && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['identity_operator'], capabilities: { read: true, reviewApplications: false, managePeople: true } });
  if (ownerReview && requestUrl.pathname === '/v1/admin/owner-requests') { const day = '2026-12-02T00:00:00.000Z', contact = { proof: { kind: 'contact', target: 'billing' } };
    return json({ contract: 'accesslobby.admin-owner-requests.v0.1', status: 'open', canManage: true, policy: ownerPolicy, nextCursor: null,
      requests: [contact, { status: 'proven', provenAt: day }, { status: 'waiting', provenAt: day, notifiedAt: day, waitEndsAt: '2026-12-03T00:00:00.000Z' }].map((over, index) => ({ ...ownerFacts({ askedBy: otherId, ...over }), id: recoveryId.replace(/7$/, String(index)),
        organizationId, organizationName: 'Sample organization with a longer name for Accra and Kumasi', organizationStatus: 'active', people: 12, askerStatus: 'active', administratorSince: '2026-06-01T00:00:00.000Z',
        website: index ? { applicationId: appId, name: 'Owned sample app', addedByAsker: index === 1 } : null, contact: index ? null : { email: 'accounts.with.a.long.address@sample-organization.example.test', code: 'K7M2P-9QX4T' },
        owners: [{ personId, status: 'active', signInIds: ['99999999-9999-4999-8999-999999999999'] }], approvals: index === 2 ? [{ by: appId, at: '2026-12-04T00:00:00.000Z', reference: 'ticket:sample-1' }] : [],
        approvedByYou: false, ownCompany: false, closedBy: null, reference: null })) }); }
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/owner-request`) return json(ownerRequestAnswer());
  if (req.url === '/v1/account/terms') return json(accountTerms());
  if (termsPublished && req.url === '/v1/admin/terms-versions') return json(adminTerms());
  if (termsPublished && req.url === '/v1/admin/legal-links') { const hosted = name => ({ url: `https://legal.example.com/${name}`, anchorText: null, needsReview: false, updatedAt: '2026-12-20T09:00:00.000Z', updatedBy: personId, reference: 'ticket:links' });
    const link = name => ({ url: `https://legal.example.com/${name}`, anchorText: name === 'terms' ? 'Terms of service' : 'Privacy notice', source: 'configured' });
    return json({ contract: 'accesslobby.admin-legal-links.v0.1', documents: { privacy: hosted('privacy'), terms: hosted('terms'), support: { url: null, anchorText: null, needsReview: false, updatedAt: null, updatedBy: null, reference: null } },
      effective: { privacy: link('privacy'), terms: link('terms'), support: null }, version: 'a'.repeat(64), canManage: true }); }
  if (operatorWaiting && req.url === '/v1/admin/waiting') return json({ contract: 'accesslobby.operator-waiting.v0.1', queues: ['recovery', 'owners', 'approvals', 'changes', 'deletions', 'reports', 'agents']
    .map(queue => ({ queue, count: operatorWaiting[queue] ?? 0, since: operatorWaiting[queue] ? '2026-12-01T00:00:00.000Z' : null, lapsesAt: queue === 'recovery' && operatorWaiting[queue] ? '2026-12-31T00:00:00.000Z' : null })) });
  if (operatorRecords && req.url === '/v1/admin/access') return json({ contract: 'accesslobby.admin.v0.1', roles: ['support_reader'], capabilities: { read: true, reviewApplications: false } });
  if (operatorRecords && req.url.startsWith('/v1/admin/')) { res.statusCode = operatorRecords; return json({ error: 'fixture_record' }); }
  if (unavailable || (sectionsUnavailable && req.url !== '/v1/me')) { res.statusCode = 503; return json({ error: 'unavailable' }); }
  if (req.url === '/v1/me') return json({ contract: 'accesslobby.identity.v0.1', person: { id: personId, status: 'active' }, ...(recoveryOpen ? { accountRecoveryOpen: true } : {}), ...(merge?.status === 'waiting' ? { accountMergeOpen: true } : {}), ...(newAccount ? { newAccount: true } : {}),
    ...(ownerNews ? { ownerRequest: { organizationId, organizationName: 'Sample organization', state: ownerNews } } : {}) });
  if (requestUrl.pathname.startsWith('/v1/applications/directory/')) return appAnswer();
  if (requestUrl.pathname.startsWith('/v1/directory/pictures/') || requestUrl.pathname.startsWith(`/v1/applications/${appId}/pictures/`)) return pictureAnswer();
  if (requestUrl.pathname.startsWith('/v1/directory/organizations/')) return organizationAnswer();
  if (requestUrl.pathname === '/v1/directory') return json(directoryAnswer(requestUrl));
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/listing`) {
    if (organizationRole === 'member') { res.statusCode = 403; return json({ error: 'membership_permission_denied' }); }
    return json(organizationListingAnswer());
  }
  if (req.url === '/v1/account/recovery') return json(recoveryState());
  if (req.url === '/v1/account/merge') return json(mergeState());
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/account-merges`) return json({ contract: 'accesslobby.organization-account-merges.v0.1', organizationId, merges: ownerMerges });
  if (req.url === '/v1/account/verification') return json({ contract: 'accesslobby.account-verification.v0.1', identity: { outcome: 'verified', decidedAt: '2026-12-20T10:00:00.000Z' } });
  if (req.url === '/v1/contexts') return json({ person: { id: personId }, contexts: [{ type: 'personal' }, ...(membership ? [{ type: 'organization', id: organizationId, name: 'Sample organization', role: 'owner', ...(secondOwner ? { secondOwnerDueAt: secondOwner.dueAt } : {}), ...organizationFacts }] : []),
    ...(sameName ? [{ type: 'organization', id: otherId, name: 'sample  Organization', role: 'member', ...organizationFacts, organizationType: 'cooperative' }] : [])],
    invitations: sameName ? [{ id: invitationId, organizationId: personId, organizationName: 'Sample organization', role: 'member', expiresAt: '2026-12-08T00:00:00.000Z', inviterName: 'Ama Mensah', organization: organizationFacts }] : [] });
  // INV-002: the recipient's page, before and after a report.
  if (req.url === `/v1/invitations/${invitationId}`) return json({ contract: 'accesslobby.invitation-link.v0.1', canRespond: true, invitation: { id: invitationId, organizationId: personId,
    organizationName: 'Sample organization', role: 'member', status: 'pending', expiresAt: '2026-12-08T00:00:00.000Z', decidedAt: null, organization: organizationFacts,
    inviter: { name: 'Ama Mensah', role: 'owner' }, sameNameAsYours: true, reported: false } });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/departures`) {
    const app = (n, name, state, proof, at = null) => ({ applicationId: `7000000${n}-0000-4000-8000-000000000000`, name, entryEnded: true, accessEnded: false, state, proof, at });
    return json({ contract: 'accesslobby.organization-departures.v0.1', organizationId, departures: [{ id: '70000000-0000-4000-8000-000000000000', personId: otherId, reason: 'removed',
      endedAt: '2026-12-01T00:00:00.000Z', memberAgain: false, apps: [app(1, 'Payroll', 'closed', 'app_told', '2026-12-01T00:00:04.000Z'), app(2, 'Stock app', 'waiting', 'sessions_ending'), app(3, 'Studio', 'cannot_confirm', 'app_decides')] }] });
  }
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/member-changes`) {
    const people = requestUrl.searchParams.getAll('person'), change = requestUrl.searchParams.get('change');
    return json({ contract: 'accesslobby.organization-member-changes.v0.1', organizationId, viewerRole: organizationRole, change, organizationApps: { total: 12, names: ['Stock app', 'Payroll'] },
      ...(leavesFrom ? { leavesFrom } : {}),
      people: people.map(id => ({ personId: id, role: id === personId ? organizationRole : 'administrator', joinedAt: recordedAt, blocked: id === personId ? (organizationRole === 'owner' ? 'last_owner' : 'managers_required') : null,
        invitationsWithdrawn: id === personId ? 0 : 2, stopsManagingApps: id !== personId, entryEnds: id === personId ? [] : ['Stock app'], companyAccess: id === personId ? [] : [{ application: 'Stock app', permission: 'sales.read' }], unitsLeft: id === personId ? [] : ['Kumasi branch', 'Night team'] })) });
  }
  if (req.url === `/v1/organizations/${organizationId}`) return json({ id: organizationId, name: 'Sample organization', role: organizationRole, members: [{ personId, role: 'owner' }, { personId: otherId, role: 'member' }], invitations: [] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/overview`) return json({
    contract: 'accesslobby.organization-overview.v0.1', person: { id: personId },
    organization: { id: organizationId, name: 'Sample organization' }, viewerRole: organizationRole, ...(organizationRole === 'owner' && staffImport === 'on' ? { staffImport: true } : {}),
    ownName, memberListVisibleTo: 'everyone',
    contacts: [{ kind: 'billing', name: 'Accounts team', email: 'accounts.with.a.long.address@sample-organization.example.test', updatedAt: recordedAt }] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/members`) return json({
    contract: 'accesslobby.organization-members.v0.1', person: { id: personId }, organizationId, viewerRole: organizationRole,
    members: [{ personId, role: organizationRole, name: ownName }, { personId: otherId, role: 'member', name: 'Kofi Boateng' }], nextCursor: null });
  // NAM-001: names for the IDs a page shows, or for a form.
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/member-names`) return json({ contract: 'accesslobby.organization-member-names.v0.1', organizationId, names: [{ personId: otherId, name: 'Kofi Boateng' }] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/invitations`) {
    if (organizationRole === 'member') { res.statusCode = 403; return json({ error: 'membership_permission_denied' }); }
    return json({ contract: 'accesslobby.organization-invitations.v0.1', person: { id: personId }, organizationId,
      viewerRole: organizationRole, asOf: recordedAt, invitations: [], nextCursor: null });
  }
  // UNIT-001: a branch holding a department holding a team.
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/units`) return json({ contract: 'accesslobby.organization-units.v0.1',
    organization: { id: organizationId, name: 'Sample organization' }, viewerRole: organizationRole, units: empty ? [] : [['branch', 'Accra'], ['department', 'Sales and customer care'], ['team', 'Van drivers']]
      .map(([kind, name], i) => ({ id: unitIds[i], parentId: i ? unitIds[i - 1] : null, kind, name, revision: '1', memberCount: i, viewerIsMember: i === 1, viewerIsLead: i === 1 })) });
  // UNIT-002: one app given to the whole department and one that could be.
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/units/${unitIds[1]}/app-rules`) return json({ contract: 'accesslobby.unit-app-rules.v0.1',
    organizationId, unitId: unitIds[1], rules: [{ id: offerId, installationId, applicationName: 'Sample shop', capabilities: ['finance', 'sales.read'], days: 90, createdAt: recordedAt,
      renews: false, endingSoon: 1, firstEnd: '2099-01-01T00:00:00.000Z' }],
    available: [{ installationId: appId, applicationName: 'Delivery planner' }] });
  if (requestUrl.pathname.startsWith(`/v1/organizations/${organizationId}/units/`)) {
    const list = requestUrl.searchParams.get('list');
    if (list === 'candidates' && organizationRole === 'member') { res.statusCode = 403; return json({ error: 'membership_permission_denied' }); }
    return json({ contract: 'accesslobby.organization-units.v0.1', organizationId, unitId: requestUrl.pathname.split('/')[5], list, viewerRole: organizationRole,
      people: list === 'candidates' ? [{ personId: otherId, role: 'member', isLead: false }] : [{ personId, role: 'owner', isLead: true }], nextCursor: null });
  }
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/email-invitations`) {
    if (organizationRole === 'member') { res.statusCode = 403; return json({ error: 'membership_permission_denied' }); }
    const invitation = (n, email, status, delivery) => ({ id: `70000000-0000-4000-8000-00000000000${n}`, email, role: 'member', status,
      createdAt: recordedAt, expiresAt: '2026-12-08T00:00:00.000Z', decidedAt: status === 'revoked' ? recordedAt : null, delivery,
      memberPersonId: null, canRevoke: status === 'pending' });
    return json({ contract: 'accesslobby.organization-email-invitations.v0.1', organizationId, viewerRole: organizationRole, emailDelivery,
      invitations: empty ? [] : [invitation(1, 'ada.with.a.rather.long.address@invitations.example.test', 'pending', emailDelivery === 'on' ? 'sent' : 'not_sent'),
        ...(requestUrl.searchParams.get('status') === 'pending' ? [] : [invitation(2, 'grace@example.test', 'expired', 'failed'), invitation(3, null, 'revoked', 'sent')])],
      nextCursor: null });
  }
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/staff-import`) {
    if (staffImport !== 'on') { res.statusCode = 404; return json({ error: 'staff_import_unavailable' }); }
    const states = ['waiting', 'expired', 'declined', 'withdrawn', 'member', 'left', 'stopped'];
    return json({ contract: 'accesslobby.staff-import.v0.1', organizationId, address: 'https://api.example.test/scim/v2', domains: ['company.example', 'staff.company.example'],
      maxKeys: 2, counts: Object.fromEntries(states.map(state => [state, empty ? 0 : 1])), nextCursor: null,
      keys: empty ? [] : [{ id: otherId, createdBy: personId, createdAt: recordedAt, expiresAt: '2027-12-01T00:00:00.000Z', lastUsedAt: recordedAt, canInvite: false }],
      people: empty ? [] : states.map((state, i) => ({ id: `80000000-0000-4000-8000-00000000000${i}`, email: `${state}.person.with.a.long.name@staff.company.example`, state,
        updatedAt: recordedAt, memberPersonId: state === 'member' || state === 'left' ? otherId : null })) });
  }
  if (requestUrl.pathname === '/v1/account/connections') {
    const q = requestUrl.searchParams.get('q')?.toLowerCase() ?? '', after = requestUrl.searchParams.get('after');
    const all = (empty ? [] : Array.from({ length: manyConnections ? 30 : 1 }, (_, index) => index)).map(index => ({
      clientId: index ? `connected-sample-${index}` : 'connected-sample-app', applicationName: index ? `Sample app ${index}` : 'Connected sample app with a longer name',
      firstConnectedAt: '2026-12-01T10:00:00.000Z', lastSignedInAt: '2026-12-13T10:00:00.000Z', currentSessions: 2, version: 1 }))
      .filter(item => item.applicationName.toLowerCase().includes(q));
    const start = after ? all.findIndex(item => after.endsWith(`Z_${item.clientId}`)) + 1 : 0, connections = all.slice(start, start + 25);
    return json({ contract: 'accesslobby.account-connections.v0.1', truncated: start + 25 < all.length, connections,
      nextCursor: start + 25 < all.length ? `2026-12-13T10:00:00.000000Z_${connections.at(-1).clientId}` : null });
  }
  if (req.url === '/v1/account/responsibilities') return json({ contract: 'accesslobby.account-responsibilities.v0.1', truncated: false,
    organizations: empty ? [] : [{ id: organizationId, name: 'Sample organization', role: 'owner', soleOwner: true, applicationCount: 2 }],
    applications: empty ? [] : [{ id: appId, name: 'Owned sample app', clientId: 'owned-sample-app', status: 'active' }],
    operatorRoles: empty ? [] : ['support_reader'] });
  if (requestUrl.pathname === `/v1/applications/${appId}/listing`) return json(listingAnswer());
  if (req.url === '/v1/account/connections/connected-sample-app/organization') {
    const { organizationId: chosen, version } = organizationChoice;
    return json({ contract: 'accesslobby.organization-choice.v0.1', clientId: 'connected-sample-app', applicationName: 'Connected sample app with a longer name',
      choice: { state: !version ? 'not_chosen' : chosen ? 'chosen' : 'none', organizationId: chosen, version, chosenAt: version ? '2026-12-22T10:00:00.000Z' : null },
      organizations: choiceOrganizations ?? [{ id: organizationId, name: 'Sample organization with a longer name', role: 'administrator' }, { id: appId, name: 'Second sample organization', role: 'member' }],
      truncated: false, launchUrl: 'https://sample.example.test/' });
  }
  if (req.url === '/v1/applications/visible') return json({ contract: 'accesslobby.applications.v0.1', applications: empty ? [] : apps });
  if (req.url === '/v1/applications/mine') return json({ contract: 'accesslobby.applications.v0.1', applications: [{ id: appId, name: 'Owned sample app', clientId: 'owned-sample-app', status: 'active', visibility: 'hidden', admission: 'grant_required' }] });
  if (requestUrl.pathname === '/v1/applications/mine-page') {
    const q = requestUrl.searchParams.get('q') ?? '', status = requestUrl.searchParams.get('status') || null,
      after = requestUrl.searchParams.get('after');
    return json({ contract: 'accesslobby.owned-applications-page.v0.1', query: { q, status }, nextCursor: null, registrationOrganizations: [], waitingRequests: 3,
      applications: (!status || status === ownedApp.status) && (!after || ownedApp.id > after) &&
        (!q || `${ownedApp.name} ${ownedApp.clientId}`.toLowerCase().includes(q.toLowerCase())) ? [ownedApp] : [] });
  }
  // OWN-002: a personal app with no pending request, and no requests waiting for the organization.
  if (requestUrl.pathname === `/v1/applications/${appId}/transfer`) return json({ contract: 'accesslobby.application-transfers.v0.1',
    applicationId: appId, owner: { kind: 'person' }, transfer: null, eligibleOrganizations: [] });
  if (requestUrl.pathname === `/v1/applications/${appId}/move`) return json({ contract: 'accesslobby.application-moves.v0.1', applicationId: appId,
    owner: { kind: 'person' }, move: null, lastMove: null, canStart: false, whyNot: 'personal_app', recentSignIn: moveRecent,
    policy: { waitingDays: 7, agreementDays: 7 }, choices: { organizations: [], people: [] } });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/application-moves`) return json({ contract: 'accesslobby.application-moves.v0.1',
    organizationId, recentSignIn: moveRecent, leaving: leavingMove ? [leavingMove] : [], arriving: [] });
  if (requestUrl.pathname === '/v1/account/application-moves') return json({ contract: 'accesslobby.application-moves.v0.1',
    recentSignIn: moveRecent, moves: offeredMove ? [offeredMove] : [] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/application-transfers`) return json({
    contract: 'accesslobby.application-transfers.v0.1', organizationId, transfers: [] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/company-apps`) return json({ contract: 'accesslobby.company-apps.v0.1',
    organizationId, organizationName: 'Sample organization', viewerRole: organizationRole, canManage: organizationRole !== 'member',
    installations: [
      ...(organizationRole !== 'member' ? [{ id: offerId, applicationName: 'Sample ledger', clientId: 'sample-ledger', publisherName: 'Sample publisher',
        state: 'offered', revision: '1', workspaceBindingRef: null, offeredAt: recordedAt, expiresAt: '2099-01-01T00:00:00.000Z' }] : []),
      { id: installationId, applicationName: 'Sample studio', clientId: 'sample-studio', publisherName: 'Sample publisher', state: 'confirmed',
        ...(organizationRole !== 'member' ? { revision: '2', workspaceBindingRef: 'workspace/sample' } : {}) }],
    myAccess: [{ installationId, capability: 'studio.read', sourceKind: 'direct', expiresAt: '2099-01-01T00:00:00.000Z' }],
    myRequests: [{ id: offerId, installationId, capability: 'studio.write', reason: 'Spring catalogue', days: 30, state: 'requested', requestedAt: recordedAt }],
    myDelegations: [{ id: appId, installationId, capability: 'studio.read', direction: 'given', otherPersonId: otherId, startsAt: recordedAt,
      endsAt: '2099-01-01T00:00:00.000Z' }] });
  // DLG-001, AREV-001, JOB-001, GUEST-001: lending, an open review with one decided line, a job rule, a job and a supplier.
  if (requestUrl.pathname === `/v1/organization-installations/${installationId}/delegations`) return json({ contract: 'accesslobby.delegations.v0.1',
    installationId, delegations: [{ id: appId, delegatorPersonId: personId, delegatePersonId: otherId, capability: 'studio.read', startsAt: recordedAt,
      endsAt: '2099-01-01T00:00:00.000Z' }] });
  const review = { id: offerId, title: 'Quarterly access review', onMissed: 'keep', dueAt: '2099-01-01T00:00:00.000Z', state: 'open', createdBy: personId,
    createdAt: recordedAt };
  // AREV-002: a schedule, and an earlier review that started and closed by itself.
  if (requestUrl.pathname === `/v1/organization-installations/${installationId}/access-reviews`) return json({ contract: 'accesslobby.access-reviews.v0.1',
    installationId, reviews: [review, { ...review, id: appId, title: 'Quarterly access review', state: 'closed', scheduled: true, closedBy: null,
      closedAt: recordedAt, closedAutomatically: true }],
    schedule: { id: appId, title: 'Quarterly access review', everyDays: 90, dueInDays: 14, onMissed: 'keep', nextStartAt: '2099-01-01T00:00:00.000Z',
      createdBy: personId, createdAt: recordedAt } });
  // NOTE-001: what needs this person's attention in the organization.
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/notices`) return json({ contract: 'accesslobby.organization-notices.v0.1',
    organizationId, manager: organizationRole !== 'member',
    lentToMe: [{ id: appId, installationId, applicationName: 'Sample studio', capability: 'studio.read', lenderPersonId: otherId, startsAt: recordedAt,
      endsAt: '2099-01-01T00:00:00.000Z' }],
    myParticipation: null,
    waitingRequests: organizationRole !== 'member' ? [{ installationId, applicationName: 'Sample studio', waiting: 2, oldestAt: recordedAt }] : [],
    sponsoredEndingSoon: organizationRole !== 'member' ? [{ personId: otherId, kind: 'supplier', supplierName: 'Sample supplier', endsAt: '2099-01-01T00:00:00.000Z' }] : [],
    withoutSponsor: [], managers: organizationRole === 'member' ? null : managersNeeded ?? { missing: 0, dueAt: null, appsPaused: false, oneOwner: false },
    secondOwner: organizationRole === 'member' ? null : secondOwner,
    leavingSoon: managersNeeded ? [{ personId: otherId, leavesFrom: '2099-01-15T00:00:00.000Z' }] : [] });
  // RPT-001: who has access across the organization.
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/access-report`) return json({ contract: 'accesslobby.organization-access-report.v0.1',
    organizationId, organizationName: 'Sample organization', generatedAt: recordedAt, truncated: false,
    apps: [{ installationId, applicationName: 'Sample studio', people: 2 }],
    rows: [{ installationId, applicationName: 'Sample studio', personId, role: organizationRole === 'member' ? 'member' : organizationRole, job: null,
      participant: null, capability: 'studio.read', sourceKind: 'direct', expiresAt: '2099-01-01T00:00:00.000Z' },
    { installationId, applicationName: 'Sample studio', personId: otherId, role: 'member', job: 'Sales',
      participant: { kind: 'supplier', supplierName: 'Sample supplier', endsAt: '2099-01-01T00:00:00.000Z' }, capability: 'sales.read', sourceKind: 'group',
      groupName: 'Sales team', expiresAt: '2099-01-01T00:00:00.000Z' }] });
  if (requestUrl.pathname === `/v1/organization-installations/${installationId}/access-reviews/${offerId}`) return json({
    contract: 'accesslobby.access-reviews.v0.1', installationId, review: { ...review, itemCount: 2, decided: 1 },
    items: [{ assignmentId: appId, termId: appId, personId: otherId, capability: 'finance', sourceKind: 'direct', expiresAt: '2099-01-01T00:00:00.000Z',
      stillOpen: true, decision: null, missed: false },
    { assignmentId: offerId, termId: appId, personId: otherId, capability: 'sales.read', sourceKind: 'group', expiresAt: '2099-01-01T00:00:00.000Z',
      stillOpen: true, decision: 'keep', missed: false, decidedBy: personId, decidedAt: recordedAt }] });
  if (requestUrl.pathname === `/v1/organization-installations/${installationId}/job-rules`) return json({ contract: 'accesslobby.job-rules.v0.1',
    installationId, rules: [{ id: appId, job: 'sales', groupId: offerId, capabilities: ['finance', 'sales.read'], days: 90, createdAt: recordedAt, members: 3,
      renews: false, endingSoon: 2, firstEnd: '2099-01-01T00:00:00.000Z' }] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/member-jobs`) return json({ contract: 'accesslobby.job-rules.v0.1',
    organizationId, asOf: recordedAt, jobs: [{ personId: otherId, termId: appId, job: 'Sales', since: recordedAt }] });
  if (requestUrl.pathname === `/v1/organizations/${organizationId}/participants`) return json({ contract: 'accesslobby.external-participants.v0.1',
    organizationId, participants: [{ termId: appId, personId: otherId, kind: 'supplier', supplierName: 'Sample supplier', sponsorPersonId: personId,
      endsAt: '2099-01-01T00:00:00.000Z', ended: false, setAt: recordedAt }] });
  if (requestUrl.pathname === `/v1/organization-installations/${installationId}/assignments`) return json({ contract: 'accesslobby.organization-assignments.v0.1',
    installationId, authorityRevision: '4', groups: [{ id: offerId, label: 'Sales team', revision: '1', termIds: [appId], followsUnit: false },
      { id: appId, label: 'Van drivers', revision: '1', termIds: [appId], followsUnit: true }],
    assignments: [{ id: appId, termId: appId, personId: otherId, capability: 'finance', sourceKind: 'direct', groupId: null, startsAt: recordedAt,
      expiresAt: '2099-01-01T00:00:00.000Z', expired: false }] });
  if (requestUrl.pathname === `/v1/organization-installations/${installationId}/access-requests`) return json({ contract: 'accesslobby.access-requests.v0.1',
    installationId, canDecide: true, requests: [{ id: offerId, termId: appId, personId: otherId, capability: 'studio.write', reason: 'Spring catalogue',
      days: 30, state: 'requested', requestedAt: recordedAt, expiresAt: '2099-01-01T00:00:00.000Z' }] });
  // ENT-001: a question to a restricted app, from both sides.
  if (requestUrl.pathname === '/v1/entry-requests') return json({ contract: 'accesslobby.my-entry-requests.v0.1', waiting: entryState !== 'waiting' ? [] : [{ clientId: 'stock-room', name: 'Stock room', requestedAt: recordedAt }] });
  if (requestUrl.pathname === '/v1/entry-requests/stock-room') return json(entryQuestion());
  if (requestUrl.pathname === `/v1/applications/${appId}/entry-requests`) return json({ contract: 'accesslobby.entry-requests.v0.1', applicationId: appId, truncated: false,
    waiting: empty || entryState !== 'waiting' ? [] : [{ personId: askerId, name: 'Ama Mensah with a longer family name', requestedAt: recordedAt }], letIn: [{ personId: otherId, name: 'Kofi Boateng' }] });
  if (requestUrl.pathname === `/v1/applications/${appId}/grants`) return json({
    contract: 'accesslobby.application-grants.v0.1', application: { id: appId, clientId: ownedApp.clientId,
      name: ownedApp.name, status: 'active', trustClass: 'first_party', admission: 'grant_required' }, nextCursor: null,
    grants: [{ personId: otherId, name: 'Kofi Boateng', signedIn: true, personStatus: 'active', status: grantStatus, grantedAt: recordedAt,
      grantedByPersonId: personId, expiresAt: null, revokedAt: grantStatus === 'revoked' ? recordedAt : null, expired: false }] });
  if (req.url === `/v1/applications/${appId}/insights`) return json({ contract: 'accesslobby.application-insights.v0.1',
    application: { id: appId, name: ownedApp.name }, countedAt: recordedAt, periodDays: 28, minimum: 5,
    totals: { connected: { value: 1204 }, joined: { value: 37 }, joinedBefore: { value: 0 }, seen: { value: 512 }, returned: { value: null } },
    directory: { listed: true, ...visibility([1860, 214, 97], [905, null, 0]) } });
  if (req.url === `/v1/applications/${appId}/market`) return json({ contract: 'accesslobby.market-insights.v0.1', application: { id: appId, name: ownedApp.name }, countedAt: recordedAt,
    periodDays: 28, minimum: 5, minimumOwners: 5, rounding: 10, own: { joined: 37, joinedBefore: 0, seen: 512, returnedShare: 80 },
    market: empty ? { joined: null, joinedBefore: null, seen: null, returnedShare: null } : { joined: 240, joinedBefore: 190, seen: 2310, returnedShare: 65 } });
  if (req.url === `/v1/applications/${appId}/machine-access`) return json(empty ? { ...machineAccess(), services: [] } : machineAccess());
  if (req.url === '/v1/account/agents') return json({ contract: personAgentsContract, truncated: false, permissions: empty ? [] : [agentPermission, endedAgentPermission], changes: empty ? [] : [personAgent.changes[0]] });
  if (req.url === `/v1/account/agents/${agentId}`) return json(personAgent);
  if (req.url === '/v1/account/sharing-record') return json({ contract: 'accesslobby.sharing-record.v0.1', truncated: false, apps: empty ? [] : [
    { clientId: 'connected-sample-app', name: 'Connected sample app', firstConnectedAt: recordedAt, lastSignedInAt: recordedAt, disconnectedAt: null,
      organizationChoices: [{ organizationName: null, none: true, chosenAt: '2026-12-12T10:00:00.000Z' }, { organizationName: 'Sample organization', none: false, chosenAt: '2026-12-01T10:00:00.000Z' }],
      agentPermissions: [{ id: permissionId, agentId, agentName: 'Weekly report writer', access: 'read', allowedAt: '2026-12-20T10:00:00.000Z', expiresAt: '2027-01-20T10:00:00.000Z', endedAt: null }] },
    { clientId: 'old-app', name: 'Old sample app', firstConnectedAt: '2026-10-01T10:00:00.000Z', lastSignedInAt: '2026-10-02T10:00:00.000Z', disconnectedAt: '2026-11-01T10:00:00.000Z', organizationChoices: [], agentPermissions: [] }] });
  // INST-001: companies the app was offered to.
  if (req.url === `/v1/applications/${appId}/installations`) return json({ contract: 'accesslobby.organization-installations.v0.1',
    applicationId: appId, installations: [{ id: installationId, applicationId: appId, clientId: 'sample-app', applicationName: 'Sample app',
      organizationId, organizationName: 'Sample organization', publisherOrganizationId: organizationId, publisherName: 'Sample publisher', state: 'confirmed',
      revision: '2', offeredAt: recordedAt, expiresAt: '2099-01-01T00:00:00.000Z', workspaceBindingRef: 'workspace/sample', decidedAt: recordedAt, endedAt: null }] });
  if (req.url === `/v1/applications/${appId}/support`) return json({ contract: 'accesslobby.application-support.v0.1',
    application: { id: appId, clientId: ownedApp.clientId, name: ownedApp.name }, siteHost: 'app.shop.com', contact: 'mailto:help@shop.com', version: 1, updatedAt: recordedAt, hidden: false, canChange: true });
  if (req.url === '/v1/application-requests') return json(applicationRequests());
  if (req.url === '/v1/application-tests') {
    const made = (id, clientId, name, state) => ({ id, clientId, name, redirectUri: 'http://localhost:3000/callback', logoutUri: 'http://localhost:3000/', createdAt: recordedAt, state });
    return json({ contract: 'accesslobby.test-applications.v0.1', limit: 5,
      tests: [made(otherId, 'test-0123456789abcdef', 'Orders (test)', 'preparing'), made(personId, 'test-fedcba9876543210', 'Shop (test)', 'ready')] });
  }
  if (req.url === '/v1/application-groups') {
    const item = (id, clientId, name, environment, visibility = 'hidden') => ({ id, clientId, name, status: 'active', visibility, environment });
    return json({ contract: 'accesslobby.application-groups.v0.1', truncated: false,
      groups: [{ id: otherId, name: 'Shop', organization: null, applications: [item(appId, ownedApp.clientId, ownedApp.name, 'live', 'discoverable'), item(personId, 'shop-test', 'Shop test', 'test')] }],
      ungrouped: [{ ...item(organizationId, 'shop-phone', 'Shop phone app', null), organization: null }] });
  }
  if (req.url === `/v1/applications/${appId}/authority-notices`) return json({ contract: 'accesslobby.authority-notice-endpoint.v0.1',
    application: { id: appId, clientId: ownedApp.clientId, name: ownedApp.name }, sending: false,
    address: { url: 'https://sample.example.com/accesslobby/notices', setAt: '2026-12-25T10:00:00.000Z' },
    deliveries: { waiting: 3, delivered: 0, stopped: 0, lastProblem: null } });
  if (req.url === `/v1/applications/${appId}/change`) return json({ contract: 'accesslobby.application-change.v0.1',
    application: { id: appId, clientId: ownedApp.clientId, name: ownedApp.name, platform: 'web', configurationHash: 'a'.repeat(64) }, current: changeFrom,
    canChange: true, peopleWithoutGrant: 12, change: ownerChange });
  if (req.url === `/v1/applications/${appId}/keys`) return json({ contract: 'accesslobby.application-keys.v0.1',
    application: { id: appId, clientId: ownedApp.clientId, name: ownedApp.name }, revision: 3, required: true, state: 'in_place', problem: null, canChange: true, maximumKeys: 2,
    keys: [{ id: otherId, keyId: 'puF7UW8dBM2AUh5YPHGQGktmd0Sins-PN8XUXDlb2gg', algorithm: 'ES256', addedAt: recordedAt, addedByCurrentManager: false }] });
  if (req.url === `/v1/applications/${appId}/connection`) return json({ contract: 'accesslobby.application-connection.v0.1',
    application: { id: appId, clientId: ownedApp.clientId, name: ownedApp.name }, checkedAt: recordedAt, recordedSince: recordedAt,
    checks: [['active', 'working'], ['domain', 'working', recordedAt], ['identity', 'working', recordedAt],
      ['entry', 'working', recordedAt, { at: recordedAt, code: 'application_entry_denied' }], ['receipt', 'working', recordedAt],
      ['session_check', 'attention', recordedAt], ['sign_out', 'not_seen'], ['sign_out_notice', 'registered']]
      .map(([id, state, lastAcceptedAt = null, lastRefusal = null]) => ({ id, state, lastAcceptedAt, lastRefusal })) });
  if (req.url === '/v1/machine-identities') return json({ contract: 'accesslobby.machine-identities.v0.1', truncated: false, identities: empty ? [] : [currentAgent()],
    owners: [{ organizationId: null, name: null, applications: [] }, { organizationId, name: 'Sample organization', applications: [{ id: appId, name: 'Owned sample app' }, { id: otherId, name: 'Second sample app' }] }] });
  if (req.url === `/v1/organizations/${organizationId}/company-checks`) return json(companyPage(!empty));
  if (req.url === `/v1/organizations/${organizationId}/outside-apps`) return json({ contract: workContract, organization: { id: organizationId, name: 'Sample organization' },
    applications: empty ? [] : [{ ...workApp, installationId: otherId, revision: '1', state: 'offered', applicationId: appId, app: 'Offered sample app', offerEndsAt: '2027-01-01T10:00:00.000Z', requests: [] }, workApp] });
  if (req.url === `/v1/organizations/${organizationId}/sharing-stops`) return json({ contract: stopsContract, organization: { id: organizationId, name: 'Sample organization' }, deletionDays: 30, truncated: false,
    stops: empty ? [] : [stop, { ...stop, version: 3, subject: `alx_${'b'.repeat(43)}`, stoppedAt: '2026-12-20T10:00:00.000Z', deleteBy: '2027-01-19T10:00:00.000Z', overdue: false, everything: false }, { ...stop, version: 4, organizationAnswer: 2, subject: `alx_${'c'.repeat(43)}`, stoppedAt: '2026-12-21T10:00:00.000Z', deleteBy: '2027-01-20T10:00:00.000Z', overdue: false, everything: false, email: false, work: true },
      { ...stop, version: 5, stay: 'd'.repeat(32), subject: `alx_${'d'.repeat(43)}`, stoppedAt: '2026-12-22T10:00:00.000Z', deleteBy: '2027-01-21T10:00:00.000Z', overdue: false, everything: false, email: false, work: true }] });
  if (req.url === '/v1/sharing-permissions') return json({ contract: sharingContract, truncated: false, permissions: empty ? [] : [sharingItem, { ...sharingItem, purposeCode: 'invoices', state: 'confirm_again' }] });
  if (req.url === `/v1/sharing-permissions/${sharingApp}/orders`) return json(sharingScreen);
  if (req.url === `/v1/machine-identities/${agentId}`) return json({ contract: 'accesslobby.machine-identities.v0.1', identity: currentAgent(), history: [
    { action: 'key_set', occurredAt: recordedAt, actorPersonId: personId }, { action: 'approved', occurredAt: recordedAt, actorPersonId: null }, { action: 'created', occurredAt: recordedAt, actorPersonId: otherId }] });
  res.statusCode = 404; json({ error: 'fixture_route_missing' });
});
function adminStaffImport() {
  const on = adminStaffStatus === 'on';
  return { contract: 'accesslobby.admin-staff-import.v0.1', organizationId, available: true, status: adminStaffStatus, domains: on ? ['company.example'] : [],
    version: on ? '1' : '0', changedAt: on ? recordedAt : null, changedBy: on ? personId : null, reference: on ? 'SAMPLE-1' : null, canManage: true, liveKeys: 0, people: 0 };
}
api.listen(3213, '127.0.0.1'); await once(api, 'listening');
const output = resolve(web, '.next/standalone/apps/web');
cpSync(resolve(web, 'public'), resolve(output, 'public'), { recursive: true });
cpSync(resolve(web, '.next/static'), resolve(output, '.next/static'), { recursive: true });
// Started as in the image, so that stopping it is checked too.
const startServer = GIT_SHA => spawn(process.execPath, ['--import', pathToFileURL(resolve(root, 'apps/web/idle-connections.mjs')).href, resolve(output, 'server.js')], { cwd: root, env: { ...process.env, GIT_SHA, WEB_BASE_URL: origin, API_INTERNAL_URL: apiOrigin, OIDC_ISSUER: `${apiOrigin}/iam`, OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: key.toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'false', OUTSIDE_APPS_ENABLED: 'true', BILLING_ENABLED: 'true', ACCOUNT_MERGE_ENABLED: 'true', OUTSIDE_SIGN_IN_ORIGIN: apiOrigin, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: '3321' }, stdio: ['ignore', 'pipe', 'pipe'] });
let server = startServer('a'.repeat(40));
let serverOutput = ''; server.stdout.on('data', chunk => serverOutput += chunk); server.stderr.on('data', chunk => serverOutput += chunk);
let browser;
const artifacts = resolve(root, 'artifacts/ui-refinement'); mkdirSync(artifacts, { recursive: true });
// The load event can precede the streamed form or briefly include two copies.
// Wait for one rendered editor. Never use label validity as a readiness signal.
async function openAppManagement(page) {
  await page.goto(`${origin}/apps/manage`);
  await page.waitForFunction(() =>
    document.querySelectorAll('main').length === 1 &&
    document.querySelectorAll('#app-name').length === 1 &&
    document.querySelector('main #app-name')?.getClientRects().length > 0 &&
    !document.querySelector('.skeleton'));
}

async function checkManagementLabels(page) {
  const controls = await page.locator('input:not([type="hidden"]), select, textarea').evaluateAll(elements =>
    elements.map(el => ({ id: el.id, labelled: el.labels.length > 0 })));
  for (const id of ['owned-app-search', 'owned-app-status', 'app-name', 'app-description', 'app-client', 'app-platform',
    'app-callback', 'app-logout', 'app-backchannel', 'app-visibility', 'app-admission']) {
    const matching = controls.filter(control => control.id === id);
    assert.equal(matching.length, 1, `Expected exactly one #${id}`);
    assert(matching[0].labelled, `unlabelled form control #${id}`);
  }
  assert(controls.every(control => control.labelled), 'unlabelled form control');
}

async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push({ name, message: String(error) }); console.error(`FAIL ${name}: ${error}`); }
  // A check that fails while answers are slowed down must not slow down and fail all the checks after it.
  finally { identityDelay = 0; sectionDelay = 0; }
}
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${origin}/manifest.webmanifest`)).ok) break; } catch {} if (server.exitCode !== null) throw new Error(serverOutput); await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ ...(process.env.UI_BROWSER_EXECUTABLE ? { executablePath: process.env.UI_BROWSER_EXECUTABLE, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {}) });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage(); page.setDefaultTimeout(8000);
  page.on('pageerror', error => consoleErrors.push(String(error)));
  await check('public landing: responsive, theme, hierarchy, links', async () => {
    for (const width of [360, 390, 412, 768, 1366, 1440]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(origin);
      await page.getByRole('heading', { name: 'One account for your apps.', exact: true }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `overflow at ${width}`);
      assert.equal(await page.getByRole('link', { name: 'Create account', exact: true }).count(), 0);
      const cta = await page.locator('.hero-actions .button-primary').boundingBox();
      const picture = await page.locator('.product-illustration').boundingBox();
      if (width < 900) assert(cta.y < picture.y);
      await page.screenshot({ path: resolve(artifacts, `home-${width}.png`), fullPage: true });
    }
    await page.getByRole('button', { name: 'Color theme: system. Activate to switch theme.', exact: true }).click();
    await page.getByRole('button', { name: 'Color theme: light. Activate to switch theme.', exact: true }).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    await page.screenshot({ path: resolve(artifacts, 'home-dark.png'), fullPage: true });
    await page.getByRole('button', { name: 'Color theme: dark. Activate to switch theme.', exact: true }).click();
    await page.getByRole('link', { name: 'Privacy information', exact: true }).click();
    await page.getByRole('heading', { name: 'Understand what belongs where.', exact: true }).waitFor();
  });
  await check('product families: visitors reach all seven, each with its real state', async () => {
    await page.setViewportSize({ width: 1366, height: 900 }); await page.goto(`${origin}/business`);
    const families = page.getByRole('region', { name: 'Everything AccessLobby offers.', exact: true });
    assert.equal(await families.getByRole('listitem').count(), 7);
    await families.getByRole('link', { name: 'Machine Identity', exact: true }).click();
    await page.waitForURL(`${origin}/products#machine-identity`);
    const machine = page.getByRole('region', { name: 'Machine Identity', exact: true });
    await machine.getByText('Partly available', { exact: true }).waitFor();
    await machine.getByRole('heading', { name: 'Not available yet', exact: true }).waitFor();
    assert.equal(await machine.getByRole('link', { name: 'Open services and agents' }).getAttribute('href'), '/apps/manage/agents');
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${origin}/products`);
      await page.screenshot({ path: resolve(artifacts, `products-${width}.png`), fullPage: true });
    }
  });
  await check('directory: visitors browse and search without signing in, and an outage is not an empty list', async () => {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${origin}/directory`);
      await page.getByRole('heading', { name: 'Lunch finder', exact: true }).waitFor();
      await page.screenshot({ path: resolve(artifacts, `directory-${width}.png`), fullPage: true });
    }
    assert.equal(await page.getByRole('link', { name: 'Open Lunch finder (lunch.example.org)', exact: true }).getAttribute('href'), 'https://lunch.example.org/');
    await page.getByRole('searchbox', { name: 'Search apps and organizations', exact: true }).fill('ledger'); await page.getByRole('searchbox').press('Enter');
    await page.waitForURL(`${origin}/directory?q=ledger&category=`);
    assert.equal(await page.locator('.directory-list li').count(), 1);
    await page.getByText('No listed organizations match “ledger”.', { exact: true }).waitFor();
    assert.match(await page.locator('meta[name="robots"]').first().getAttribute('content'), /noindex/);
    await page.goto(`${origin}/directory?q=secret`); await page.getByRole('heading', { name: 'Nothing listed matches “secret”', exact: true }).waitFor();
    // One search finds an app and an organization; each kind can be shown alone.
    await page.goto(`${origin}/directory?q=lunch`); await page.getByRole('heading', { level: 3, name: 'Lunch finder', exact: true }).waitFor();
    await page.getByRole('heading', { level: 3, name: /^Mensah Kitchens/ }).waitFor();
    await page.getByRole('navigation', { name: 'Show', exact: true }).getByRole('link', { name: 'Organizations', exact: true }).click();
    await page.waitForURL(`${origin}/directory?q=lunch&kind=organizations`);
    await page.getByRole('link', { name: 'Organizations', exact: true, includeHidden: false }).and(page.locator('[aria-current="page"]')).waitFor();
    assert.equal(await page.getByText('Lunch finder').count(), 0);
    // A category shows only apps, and an organization search does not offer it.
    assert.equal(await page.getByLabel('App category', { exact: true }).count(), 0);
    await page.goto(`${origin}/directory`); await page.getByLabel('App category', { exact: true }).filter({ visible: true }).selectOption({ label: 'Food and drink' });
    await page.getByRole('button', { name: 'Search', exact: true }).click(); await page.getByText('Apps in Food and drink.', { exact: false }).filter({ visible: true }).waitFor();
    assert.equal(await page.locator('.directory-list li').filter({ visible: true }).count(), 1); assert.equal(await page.getByRole('heading', { name: 'Organizations', exact: true }).count(), 0);
    await page.goto(`${origin}/directory?q=ledger&category=food`); await page.getByText('No listed apps match “ledger” in Food and drink.', { exact: true }).filter({ visible: true }).waitFor();
    await page.goto(`${origin}/directory?kind=apps&after=not%20a%20cursor`); await page.getByText('This directory link is not valid.').waitFor();
    empty = true; await page.goto(`${origin}/directory`); await page.getByRole('heading', { name: 'Nothing is listed yet', exact: true }).waitFor(); empty = false;
    unavailable = true;
    try {
      await page.goto(`${origin}/directory`); await page.getByRole('heading', { name: 'The directory could not be checked', exact: true }).waitFor();
      assert.equal(await page.getByText('Nothing is listed yet').count(), 0);
    } finally { unavailable = false; }
    // Operators can keep the directory for signed-in people. Visitors are told nothing about what is listed.
    directoryOpen = false;
    try {
      for (const width of [390, 1366]) {
        await page.setViewportSize({ width, height: 900 }); await page.goto(`${origin}/directory?q=lunch`);
        await page.getByRole('heading', { name: 'Sign in to see the directory', exact: true }).waitFor();
        assert.equal(await page.locator('.directory-list, .directory-search').count(), 0);
        await page.screenshot({ path: resolve(artifacts, `directory-closed-${width}.png`), fullPage: true });
      }
      // An app's own page answers the same for a listed app and one that is not.
      for (const id of ['lunch-finder', 'owned-sample-app', `organizations/${kitchenId}`, `organizations/${organizationId}`]) {
        assert.equal((await page.goto(`${origin}/directory/${id}`)).status(), 200);
        await page.getByRole('heading', { name: 'Sign in to see the directory', exact: true }).waitFor();
        assert.equal(await page.getByText('Lunch finder').count(), 0);
      }
      assert.equal(await page.locator('.directory').getByRole('link', { name: 'Sign in', exact: true }).getAttribute('href'), '/auth/login?returnTo=%2Fdirectory');
      assert.match(await page.locator('meta[name="robots"]').first().getAttribute('content'), /noindex/);
    } finally { directoryOpen = true; }
  });
  await check('an app page labels text written by AI and names its sources; an unlisted app is simply not found', async () => {
    await page.goto(`${origin}/directory`); await page.getByRole('link', { name: 'Lunch finder', exact: true }).click();
    await page.waitForURL(`${origin}/directory/lunch-finder`);
    await page.getByText('Written by AI', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'About Lunch finder', exact: true }).getAttribute('rel'), 'nofollow noreferrer');
    // Every picture is described in words and drawn; the app beside it is one click away.
    for (const { description } of pictures) {
      const picture = page.getByRole('img', { name: description, exact: true }); await picture.scrollIntoViewIfNeeded();
      await page.waitForFunction(alt => [...document.images].some(image => image.alt === alt && image.complete && image.naturalWidth > 0), description);
    }
    const kept = await page.request.get(`${origin}/directory/pictures/${pictures[0].id}`);
    assert.equal(kept.headers()['content-type'], 'image/png'); assert.equal(kept.headers()['cache-control'], 'public, max-age=300');
    assert.equal((await page.request.get(`${origin}/directory/pictures/${kitchenId}`)).status(), 404);
    await page.getByRole('region', { name: 'Related apps', exact: true }).getByRole('link', { name: /^Shop ledger/ }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Food and drink', exact: true }).getAttribute('href'), '/directory?kind=apps&category=food');
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `directory-app-${width}.png`), fullPage: true }); }
    await page.goto(`${origin}/directory/shop-ledger`); await page.getByRole('heading', { level: 1, name: /^Shop ledger/ }).waitFor();
    assert.equal(await page.getByText('Written by AI').count(), 0);
    assert.equal((await page.goto(`${origin}/directory/owned-sample-app`)).status(), 404);
    unavailable = true;
    try { await page.goto(`${origin}/directory/lunch-finder`); await page.getByRole('heading', { name: 'This app could not be checked', exact: true }).waitFor(); }
    finally { unavailable = false; }
  });
  await check('an organization page says who wrote it and lists its apps; an unlisted organization is simply not found', async () => {
    await page.goto(`${origin}/directory/lunch-finder`); await page.getByRole('link', { name: publicOrganizations[0].name, exact: true }).click();
    await page.waitForURL(`${origin}/directory/organizations/${kitchenId}`);
    await page.getByText(/AccessLobby has not checked who it is/).waitFor();
    await page.getByRole('link', { name: 'Lunch finder', exact: true }).waitFor();
    assert.match(await page.locator('meta[name="robots"]').first().getAttribute('content'), /noindex/);
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `directory-organization-${width}.png`), fullPage: true }); }
    assert.equal((await page.goto(`${origin}/directory/organizations/${organizationId}`)).status(), 404);
    unavailable = true;
    try { await page.goto(`${origin}/directory/organizations/${kitchenId}`); await page.getByRole('heading', { name: 'This organization could not be checked', exact: true }).waitFor(); }
    finally { unavailable = false; }
  });
  await check('developer documentation: a visitor gets from the guide to one error and to the API file', async () => {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [path, name] of [['', 'overview'], ['/connect', 'connect'], ['/services', 'services'], ['/moving', 'moving'], ['/outages', 'outages'], ['/wordpress', 'wordpress'], ['/api', 'api']]) {
        await page.goto(`${origin}/developers${path}`);
        await page.screenshot({ path: resolve(artifacts, `developers-${name}-${width}.png`), fullPage: true });
      }
    }
    await page.goto(`${origin}/developers/connect`);
    await page.getByRole('navigation', { name: 'Developer documentation', exact: true }).getByRole('link', { name: 'API and errors', exact: true }).click();
    await page.waitForURL(`${origin}/developers/api`);
    await page.locator('#v1-application-entry').getByRole('link', { name: 'application_entry_denied', exact: true }).click();
    await page.waitForURL(`${origin}/developers/api#error-application_entry_denied`);
    const file = await page.request.get(`${origin}/developers/openapi.json`);
    assert.equal(file.status(), 200);
    assert.equal((await file.json()).openapi, '3.1.0');
  });
  developerPaths.push('/developers/wordpress');
  await check('WordPress guide: a site owner downloads the exact file its checksum describes', async () => {
    await page.goto(`${origin}/developers/wordpress`);
    const link = page.getByRole('link', { name: /^Download version / });
    const file = await page.request.get(origin + await link.getAttribute('href'));
    assert.equal(file.status(), 200);
    await page.getByText(createHash('sha256').update(await file.body()).digest('hex'), { exact: true }).waitFor();
  });
  await check('protected routes do not assert identity without a session', async () => {
    for (const path of ['/account', '/apps', '/apps/manage', '/identity', '/contexts', `/organizations/${organizationId}`, '/sign-out']) {
      // Signed-out /sign-out deliberately keeps shared sign-out reachable instead of a sign-in gate.
      await page.goto(origin + path); await page.getByRole('heading', { name: path === '/sign-out' ? 'Sign out of shared sign-in' : 'Sign in to continue', exact: true }).waitFor();
      assert.equal(await page.getByRole('heading', { name: "You're signed in", exact: true }).count(), 0);
      assert.match((await page.request.get(origin + path)).headers()['cache-control'] ?? '', /no-store/);
    }
  });
  await check('signed-out recovery gives public instructions without asserting a signed-in identity', async () => {
    const response = await page.goto(origin + '/recovery');
    assert.equal(response.status(), 200);
    assert.match(response.headers()['cache-control'] ?? '', /no-store/);
    await page.getByRole('heading', { name: 'Recovery & help', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Forgot your password?', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: "You're signed in", exact: true }).count(), 0);
    assert.equal(await page.getByRole('navigation', { name: 'Account navigation', exact: true }).count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Open sign-in', exact: true }).count(), 0, 'One answer at a time');
    await page.getByRole('heading', { name: 'Forgot your password?', exact: true }).click();
    assert.equal(await page.getByRole('link', { name: 'Open sign-in', exact: true }).getAttribute('href'), '/auth/login?intent=switch');
  });
  const token = await new EncryptJWT({ accessToken: 'ui-test-only' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key);
  // Its own line, so that two changes adding pages do not clash on the long lists below.
  const agentPaths = ['/apps/agents', `/apps/agents/${agentId}`, `/apps/manage/${appId}/agents`, `/apps/manage/${appId}/market`, '/apps/record'];
  const appToolPaths = [...agentPaths, `/apps/manage/${appId}/support`, `/help/app/${ownedApp.clientId}`, '/apps/manage/agents', '/apps/manage/groups', '/apps/manage/tests', '/apps/manage/requests', `/apps/manage/agents/${agentId}`, '/apps/sharing', sharingUrl, companyUrl, stoppedUrl, workUrl];
  const session = () => context.addCookies([{ name: 'al-session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  await session();
  const rememberedAt = Math.floor(Date.now() / 1000), rememberedList = await new EncryptJWT({ contract: 'accesslobby.remembered-accounts.v0.1', accounts: [
    { handle: 'A'.repeat(22), name: 'Ama Mensah', email: 'ama.mensah.with-a-long-address@example.test', usedAt: rememberedAt }, { handle: 'B'.repeat(22), name: null, email: 'kofi@example.test', usedAt: rememberedAt }] })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key);
  await context.addCookies([{ name: 'al-accounts', value: rememberedList, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  await check('switching account ends the current sign-in once and opens sign-in for the chosen account', async () => {
    const other = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } }), cookie = (name, value) => ({ name, value, url: origin, httpOnly: true, sameSite: 'Lax' });
    const markers = () => mutations.filter(item => item.path === '/v1/session/end').length, before = markers(), endings = endedIssuerSessions.length;
    try {
      const sealed = await new EncryptJWT({ accessToken: namedToken }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key);
      await other.addCookies([cookie('al-session', sealed), cookie('al-accounts', rememberedList)]);
      const list = await other.newPage(); list.setDefaultTimeout(8000);
      await list.goto(`${origin}/accounts?returnTo=%2Fsecurity`); await list.getByRole('heading', { name: /account$/, level: 1 }).waitFor();
      await list.screenshot({ path: resolve(artifacts, 'accounts-phone.png'), fullPage: true });
      await list.getByRole('button', { name: 'Remove kofi@example.test from this browser', exact: true }).click(); await list.getByText('Removed from this browser.').waitFor();
      assert.equal(await list.getByText('kofi@example.test').count(), 0);
      await list.goto(`${origin}/accounts?returnTo=%2Fsecurity`);
      await list.getByRole('button', { name: /Ama Mensah/ }).first().click(); await list.waitForURL('**/iam/auth?**');
      const asked = new URL(list.url()).searchParams;
      assert.equal(asked.get('login_hint'), 'ama.mensah.with-a-long-address@example.test'); assert.equal(asked.get('prompt'), 'login');
      assert.equal(markers(), before + 1); assert.equal(endedIssuerSessions.length, endings + 1);
      assert(!(await other.cookies()).some(item => item.name === 'al-session'));
      // Back in the app the switch started from: it is in no list of visible apps, as a hidden app.
      await other.addCookies([cookie('al-session', sealed)]); const state = entryState;
      try {
        for (const [next, address] of [['open', 'https://stock.example.test/'], ['can_ask', '/apps/enter/stock-room']]) {
          entryState = next; const answer = await other.request.get(`${origin}/apps/open/stock-room`, { maxRedirects: 0 });
          assert.equal(answer.status(), 307); assert.equal(answer.headers().location, address);
        }
      } finally { entryState = state; }
    } finally { await other.close(); }
  });
  await check('a directory closed to visitors still opens for signed-in people', async () => {
    directoryOpen = false;
    try { await page.goto(`${origin}/directory`); await page.getByRole('heading', { name: 'Lunch finder', exact: true }).waitFor();
      await page.goto(`${origin}/directory/lunch-finder`); await page.getByText('Written by AI', { exact: true }).filter({ visible: true }).waitFor(); }
    finally { directoryOpen = true; }
  });
  await check('home greets a person by name, goes back to the last app and leaves a new account alone', async () => {
    const named = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const cookie = (name, value) => ({ name, value, url: origin, httpOnly: true, sameSite: 'Lax' });
    apps[2].lastUsedAt = '2026-12-14T09:00:00.000Z';
    try {
      const sealed = await new EncryptJWT({ accessToken: namedToken }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key);
      await named.addCookies([cookie('al-session', sealed), cookie('al-two-step', 'off')]);
      const home = await named.newPage(); home.setDefaultTimeout(8000); newAccount = true;
      await home.goto(`${origin}/account`); await home.getByRole('heading', { name: 'Hello, Ama', exact: true }).waitFor();
      await home.getByRole('link', { name: `Continue to ${apps[2].name}`, exact: true }).waitFor();
      await home.waitForLoadState('networkidle'); assert.equal(await home.getByRole('dialog').count(), 0, 'Day one has no two-step window');
      await home.screenshot({ path: resolve(artifacts, 'home-named-phone.png'), fullPage: true });
      newAccount = false; await home.reload(); await home.getByRole('dialog').waitFor();
    } finally { newAccount = false; delete apps[2].lastUsedAt; await named.close(); }
  });
  await check('apps: favourites and recently used come first, and a favourite can be added and removed', async () => {
    apps[2].lastUsedAt = '2026-12-14T09:00:00.000Z'; apps[0].lastUsedAt = '2026-12-13T09:00:00.000Z';
    const names = label => page.getByRole('region', { name: label, exact: true }).locator('li strong').allTextContents();
    await page.goto(`${origin}/apps`);
    assert.deepEqual(await names('Recently used'), ['Sample app 3', 'Sample app 1']);
    assert.equal(await page.getByRole('region', { name: 'Favourites', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Add to favourites: Sample app 1', exact: true }).click();
    await page.getByRole('status').getByText('Added to your favourites.', { exact: true }).waitFor();
    assert.deepEqual(mutations.at(-1).body, { favourite: true });
    assert.deepEqual(await names('Favourites'), ['Sample app 1']); assert.deepEqual(await names('Recently used'), ['Sample app 3']);
    assert.equal((await names('Other apps')).length, 6);
    for (const width of [320, 390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `apps-favourites-${width}.png`), fullPage: true }); }
    await page.goto(`${origin}/account`); await page.locator('.app-card-list strong').first().waitFor();
    assert.deepEqual((await page.locator('.app-card-list strong').allTextContents()).slice(0, 2), ['Sample app 1', 'Sample app 3']);
    // A change made from a search returns to that search.
    await page.goto(`${origin}/apps?q=app+1`); await page.getByRole('button', { name: 'Remove from favourites: Sample app 1', exact: true }).click();
    await page.waitForURL(`${origin}/apps?q=app+1&favourite=removed`);
    assert.equal(await page.getByRole('region', { name: 'Favourites', exact: true }).count(), 0);
    apps[0].favourite = true; // Keep one of each for the size and WCAG checks below.
    mutations.length = 0;
  });
  await check('doubled text on a phone cuts no label in the header or navigation', async () => {
    await page.setViewportSize({ width: 390, height: 900 });
    for (const path of ['/account', `/organizations/${organizationId}`]) {
      await page.goto(origin + path);
      await page.waitForFunction(() => !document.querySelector('.skeleton') && document.querySelectorAll('main').length === 1);
      const cut = await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
        return [...document.querySelectorAll('header *, nav *')].filter(el => el.textContent.trim() && el.clientWidth > 4
          && getComputedStyle(el).overflowX !== 'visible' && getComputedStyle(el).overflowX !== 'auto' && el.scrollWidth > el.clientWidth + 2).map(el => el.textContent.trim());
      });
      assert.deepEqual(cut, [], path);
      const label = await page.locator('.context-switch').boundingBox();
      assert(label.width > 300 && label.height < 200, `${path}: the personal or organization label has room for whole words`);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), path);
      await page.screenshot({ path: resolve(artifacts, `large-text-${path === '/account' ? 'home' : 'organization'}.png`) });
    }
  });
  await check('every public and account page fits 320–1920 px with 24 px targets and readable text', async () => {
    const problems = [];
    const paths = ['/', '/business', '/products', '/directory', '/directory/lunch-finder', '/help', '/privacy', '/recovery', '/verify-email', '/sign-out', '/account', '/apps', '/apps/manage',
      `/apps/manage/${appId}/grants`, `/apps/manage/${appId}/insights`, `/apps/manage/${appId}/connection`, `/apps/manage/${appId}/change`, `/apps/manage/${appId}/keys`, `/apps/manage/${appId}/notices`, `/apps/manage/${appId}/listing`, '/switch', '/accounts', '/apps/access', '/apps/connected', '/apps/connected/connected-sample-app/organization', '/apps/enter/stock-room', '/contexts', `/organizations/${organizationId}`, `/organizations/${organizationId}/apps`, `/organizations/${organizationId}/apps/${installationId}`, `/organizations/${organizationId}/apps/${installationId}/reviews`, `/organizations/${organizationId}/apps/${installationId}/rules`, `/organizations/${organizationId}/apps/people`, `/organizations/${organizationId}/apps/report`, `/apps/manage/${appId}/companies`, structure, `${structure}/${unitIds[1]}`, `/organizations/${organizationId}?section=email-invitations`, `/organizations/${organizationId}/members/change?change=remove&person=${otherId}`, `/invitations/${invitationId}`, `/organizations/${organizationId}/new-owner`, `/organizations/${organizationId}/staff-import`, `/admin/organizations/${organizationId}/staff-import`, '/identity', '/identity/responsibilities', '/security', '/security/history',
      '/security/recovery-key', '/recovery/request', '/accounts/merge', '/accounts/merge/closed'];
    for (const width of [320, 390, 768, 1024, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of [...listingPaths, ...developerPaths, ...appToolPaths, ...paths, '/trust', '/legal/privacy', '/legal/terms']) {
        await page.goto(origin + path);
        await page.waitForFunction(() => !document.querySelector('.skeleton') && document.querySelectorAll('main').length === 1);
        const found = await page.evaluate(() => {
          const out = [];
          if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`page ${document.documentElement.scrollWidth}px wide`);
          if (document.querySelectorAll('h1').length !== 1) out.push(`${document.querySelectorAll('h1').length} h1 elements`);
          for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, summary')) {
            const box = el.getBoundingClientRect(), style = getComputedStyle(el);
            if (!box.width || style.visibility === 'hidden') continue;
            // WCAG 2.5.8 exempts links inside running text.
            if (el.tagName === 'A' && style.display === 'inline' && el.closest('p, li, dd, td') && !el.matches('.text-link')) continue;
            if (box.width < 24 || box.height < 24) out.push(`target "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30)}" ${Math.round(box.width)}x${Math.round(box.height)}`);
          }
          for (const el of document.querySelectorAll('body *')) {
            if (el.children.length || !el.textContent.trim() || !el.getClientRects().length) continue;
            if (parseFloat(getComputedStyle(el).fontSize) < 11) out.push(`text "${el.textContent.trim().slice(0, 30)}" ${getComputedStyle(el).fontSize}`);
          }
          return out;
        });
        if (found.length) problems.push(`${path} at ${width}px: ${[...new Set(found)].slice(0, 5).join('; ')}`);
      }
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    assert.deepEqual(problems, []);
  });
  await check('connected apps: search and pages keep the list reachable', async () => {
    manyConnections = true;
    try {
      await page.goto(`${origin}/apps/connected`);
      await page.getByRole('main').getByText('25 connected apps on this page.', { exact: true }).waitFor();
      await page.getByRole('link', { name: 'Next page', exact: true }).click();
      await page.getByRole('main').getByText('5 connected apps on this page.', { exact: true }).waitFor();
      await page.getByRole('link', { name: 'First page', exact: true }).waitFor();
      await page.getByRole('searchbox', { name: 'Find a connected app' }).fill('app 29');
      await page.getByRole('button', { name: 'Find apps', exact: true }).click();
      await page.getByRole('main').getByText('1 connected app matching “app 29”.', { exact: true }).waitFor();
      await page.goto(`${origin}/apps/connected?q=nothing`);
      await page.getByRole('main').getByText('No connected apps here.').waitFor();
      await page.goto(`${origin}/apps/connected?after=elsewhere`);
      await page.getByRole('link', { name: 'Start again', exact: true }).click();
      await page.getByRole('main').getByText('25 connected apps on this page.', { exact: true }).waitFor();
    } finally { manyConnections = false; }
  });
  await check('my responsibilities: shows what depends on the person, and never hides a failed read as none', async () => {
    await page.goto(`${origin}/identity`);
    await page.getByText('ZeroTrust Verify confirmed your identity on').filter({ visible: true }).waitFor();
    await page.getByRole('link', { name: 'My responsibilities →', exact: true }).click();
    await page.getByRole('heading', { name: 'My responsibilities', exact: true }).waitFor();
    await page.getByRole('main').getByText('You are the only owner.', { exact: false }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Open organization → Sample organization', exact: true }).getAttribute('href'), `/organizations/${organizationId}`);
    assert.equal(await page.getByRole('link', { name: 'Manage app → Owned sample app', exact: true }).getAttribute('href'), `/apps/manage/${appId}`);
    try {
      empty = true; await page.reload(); await page.getByRole('heading', { name: 'Nothing here depends on you', exact: true }).waitFor(); empty = false;
      sectionsUnavailable = true; await page.reload();
      await page.getByRole('heading', { name: 'Your responsibilities could not be checked', exact: true }).waitFor();
      assert.equal(await page.getByRole('main').getByText('Nothing here depends on you').count(), 0);
    } finally { empty = false; sectionsUnavailable = false; }
  });
  await check('route and section skeletons never invent signed-in state', async () => {
    identityDelay = 1200; sectionDelay = 1800;
    await page.goto(`${origin}/account`, { waitUntil: 'commit' });
    await page.getByText('Loading identity', { exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: "You're signed in", exact: true }).count(), 0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // Found and read in one step: a skeleton that the page has just replaced has no style any more, and read '' here.
    await page.waitForFunction(() => { const el = document.querySelector('.skeleton'); return el && getComputedStyle(el).animationName === 'none'; });
    await page.screenshot({ path: resolve(artifacts, 'account-loading.png') });
    await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
    await page.getByText('Loading organizations and invitations', { exact: true }).waitFor();
    await page.getByText('1 organization', { exact: true }).waitFor();
    assert.equal(await page.getByText(personId, { exact: true }).count(), 1);
    identityDelay = 0; sectionDelay = 0;
    await page.getByText('Sample app 4', { exact: true }).filter({ visible: true }).waitFor();
    await page.screenshot({ path: resolve(artifacts, 'account-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: resolve(artifacts, 'account-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
  });
  await check('context selection remains person-bound and membership-rechecked', async () => {
    await page.goto(`${origin}/contexts`); await page.getByRole('button', { name: 'Select organization', exact: true }).click();
    await page.waitForURL('**/contexts?notice=selected');
    assert((await context.cookies()).some(cookie => cookie.name === 'al-context'));
    await page.goto(`${origin}/account`); await page.getByText('Sample organization', { exact: true }).filter({ visible: true }).waitFor();
    membership = false; await page.reload(); await page.getByText('Acting for yourself', { exact: true }).filter({ visible: true }).waitFor(); membership = true;
  });
  await check('apps have a consumer view, search and truthful empty state', async () => {
    await page.goto(`${origin}/apps`); await page.getByText('Sample app 8', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await page.locator('input[name="redirectUri"]').count(), 0);
    await page.getByRole('searchbox').fill('app 8'); assert.equal(await page.locator('.app-card-list li').count(), 1);
    await page.getByRole('searchbox').fill('missing'); await page.getByText('No apps match your search.', { exact: true }).waitFor();
    empty = true; await page.reload(); await page.getByRole('heading', { name: 'No apps listed', exact: true }).waitFor(); empty = false;
  });
  await check('branches, departments and teams: a manager arranges them, a member only sees them', async () => {
    const count = mutations.length;
    await page.goto(origin + structure);
    await page.getByRole('link', { name: 'Van drivers', exact: true }).waitFor();
    assert.equal(await page.locator('.unit-tree .unit-tree .unit-tree li').count(), 1, 'the team is nested under its department and branch');
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: resolve(artifacts, `structure-${width}.png`), fullPage: true });
    }
    await page.getByLabel('Name', { exact: true }).fill('Night drivers');
    await page.getByLabel('Inside', { exact: true }).selectOption({ label: 'Accra › Sales and customer care' });
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.waitForURL(`${origin}${structure}/${unitIds[2]}?notice=created`);
    assert.deepEqual(mutations[count].body, { kind: 'team', name: 'Night drivers', parentId: unitIds[1] });
    await page.goto(`${origin}${structure}/${unitIds[1]}`);
    await page.getByRole('heading', { name: 'Sales and customer care', exact: true, level: 1 }).waitFor();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: resolve(artifacts, `unit-${width}.png`), fullPage: true });
    }
    await page.getByRole('checkbox', { name: 'Kofi Boateng' }).check();
    await page.getByRole('button', { name: 'Add chosen people', exact: true }).click();
    await page.waitForURL('**/structure/*?notice=add');
    assert.deepEqual(mutations[count + 1].body, { change: 'add', personIds: [otherId] });
    await page.getByRole('button', { name: `Remove as lead: member with ID ${personId.slice(0, 8)}`, exact: true }).click();
    await page.waitForURL('**/structure/*?notice=clear_lead');
    assert.deepEqual(mutations[count + 2].body, { change: 'clear_lead', personIds: [personId] });
    await page.getByRole('button', { name: `Remove from Sales and customer care: member with ID ${personId.slice(0, 8)}`, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(mutations.length, count + 3, 'a cancelled removal sends nothing');
    // UNIT-002: the whole department gets an app, and stopping asks first.
    await page.getByRole('checkbox', { name: 'See projects', exact: true }).check();
    await page.getByRole('button', { name: 'Give to everyone here', exact: true }).click();
    await page.waitForURL('**/structure/*?notice=given');
    assert.deepEqual(mutations[count + 3].body, { installationId: appId, capabilities: ['project.read'], days: 90, renews: false });
    await page.getByRole('button', { name: 'Stop giving Sample shop', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(mutations.length, count + 4, 'a cancelled stop sends nothing');
    // Later checks count the requests they cause themselves.
    mutations.length = count;
    organizationRole = 'member';
    try {
      for (const path of [structure, `${structure}/${unitIds[1]}`]) {
        await page.goto(origin + path); await page.locator('.unit-tree').first().waitFor();
        assert.equal(await page.locator('main form[method="post"]').count(), 0, path);
      }
    } finally { organizationRole = 'owner'; }
    empty = true; await page.goto(origin + structure); await page.getByText('Nothing here yet.', { exact: false }).waitFor(); empty = false;
  });
  await check('a person picks one organization, or none, for an app and sees what the app sees', async () => {
    const choicePage = `${origin}/apps/connected/connected-sample-app/organization`;
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(`${origin}/apps/connected`);
    await page.getByRole('link', { name: /^Choose which organization/ }).click();
    await page.waitForURL(choicePage);
    await page.getByRole('main').getByText('You have not chosen yet.', { exact: false }).waitFor();
    assert.equal(await page.locator('input[name=organization]:checked').count(), 0, 'nothing is chosen for the person');
    await page.screenshot({ path: resolve(artifacts, 'organization-choice-desktop.png'), fullPage: true });
    await page.getByRole('radio', { name: /^Sample organization/ }).check();
    await page.getByRole('button', { name: 'Save choice' }).click();
    await page.waitForURL(`${choicePage}?notice=saved`);
    await page.getByRole('main').getByText('sees only Sample organization with a longer name.', { exact: false }).waitFor();
    assert.equal(await page.getByRole('link', { name: /^Return to Connected sample app/ }).getAttribute('href'), 'https://sample.example.test/');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: resolve(artifacts, 'organization-choice-phone.png'), fullPage: true });
    await page.getByRole('radio', { name: 'None of them' }).check();
    await page.getByRole('button', { name: 'Save choice' }).click();
    await page.getByRole('main').getByText('sees none of your organizations.', { exact: false }).waitFor();
    assert.deepEqual(mutations.splice(0).map(item => item.body), [{ expectedVersion: 0, organizationId }, { expectedVersion: 1, organizationId: null }]);
    await page.setViewportSize({ width: 1366, height: 900 });
  });
  await check('app insights keep hidden, empty and counted totals apart', async () => {
    await page.goto(`${origin}/apps/manage/${appId}/insights`);
    const total = label => page.getByRole('region', { name: 'People using this app' }).locator('.data-row').filter({ hasText: label }).locator('dd').innerText();
    assert.deepEqual([await total('Connected now'), await total('Came back'), await total('First time, 28 days before that')], ['1,204', 'Fewer than 5', 'None']);
    const listed = page.getByRole('region', { name: 'In the public directory', exact: true });
    assert.deepEqual(await listed.locator('dd').allInnerTexts(), ['1,860', '214', '97', '905', 'Fewer than 5', 'None']);
    await page.screenshot({ path: resolve(artifacts, 'app-insights-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: resolve(artifacts, 'app-insights-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
  });
  await check('quick switch: only apps this person can open now, one tap each', async () => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${origin}/switch`);
    await page.screenshot({ path: resolve(artifacts, 'switch-390.png'), fullPage: true });
    assert.deepEqual(await page.locator('.switch-list a').evaluateAll(links => links.map(link => link.href)), ['https://app0.shop.com/', 'https://app2.shop.com/']);
  });
  await check('app connection: a gap, a refusal and something not seen read differently', async () => {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${origin}/apps/manage/${appId}/connection`);
      await page.screenshot({ path: resolve(artifacts, `app-connection-${width}.png`), fullPage: true });
    }
    await page.getByRole('main').getByText('1 check needs attention.', { exact: true }).waitFor();
    const row = name => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) });
    assert.match(await row('Session check').innerText(), /Needs attention[\s\S]*stopped checking/);
    assert.match(await row('Entry check').innerText(), /Working[\s\S]*needs an entry grant/);
    assert.match(await row('Sign out everywhere').innerText(), /Not seen yet/);
  });
  await check('app keys: a key whose adder left asks for a replacement, and the only required key cannot be removed', async () => {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${origin}/apps/manage/${appId}/keys`);
      await page.screenshot({ path: resolve(artifacts, `app-keys-${width}.png`), fullPage: true });
    }
    await page.getByRole('alert').filter({ hasText: 'no longer manages this app' }).waitFor();
    assert.equal(await page.getByRole('button', { name: /^Remove/ }).count(), 0);
    await page.getByRole('button', { name: 'Stop requiring a key', exact: true }).waitFor();
    await page.getByRole('textbox', { name: 'Public key', exact: true }).waitFor();
  });
  await check('app change: the present settings are filled in, and each state offers its one next step', async () => {
    const shot = async name => { for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${origin}/apps/manage/${appId}/change`);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} fits at ${width}`);
      await page.screenshot({ path: resolve(artifacts, `app-change-${name}-${width}.png`), fullPage: true });
    } };
    const button = name => page.getByRole('button', { name, exact: true });
    try {
      await shot('form');
      assert.equal(await page.getByRole('textbox', { name: 'Callback URL', exact: true }).inputValue(), changeFrom.redirectUri);
      assert(await page.getByRole('radio', { name: 'Anyone signed in to AccessLobby' }).isChecked());
      await page.getByRole('main').getByText('12 people who entered before have no').waitFor();
      ownerChange = appChange();
      await shot('prove');
      await button('Check the record').waitFor(); assert.equal(await button('Send for review').count(), 0);
      ownerChange = appChange({ status: 'approved', revision: 3, proof: { ...appChange().proof, checkedAt: recordedAt }, reviewedAt: recordedAt, problem: 'address_proof_missing' });
      await shot('approved');
      await page.getByRole('alert').filter({ hasText: 'The DNS record was not found when we checked again' }).waitFor();
      await button('Switch to the new address').click();
      await page.getByRole('dialog').getByText('Sign-in stops working at the present address').waitFor();
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
      ownerChange = appChange({ status: 'switching', revision: 4, reviewedAt: recordedAt });
      await page.reload();
      await page.getByRole('link', { name: 'Check again', exact: true }).waitFor(); assert.equal(await button('Withdraw request').count(), 0);
      ownerChange = appChange({ status: 'declined', revision: 2, reviewedAt: recordedAt, closedAt: recordedAt, reviewNote: 'The new domain belongs to another company.' });
      await shot('declined');
      await page.getByRole('main').getByText('The new domain belongs to another company.').waitFor(); await button('Send for review').waitFor();
    } finally { ownerChange = null; await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('speed is counted when a page is left, without anything about the visitor', async () => {
    speedVisits.length = 0;
    await page.goto(`${origin}/organizations/${organizationId}`, { waitUntil: 'networkidle' }); await page.mouse.click(5, 5);
    await page.goto(`${origin}/help`);
    // The page that was open before this check may report in as well.
    const visits = () => speedVisits.filter(visit => visit.body.page === '/organizations/:id');
    for (let wait = 0; wait < 50 && !visits().length; wait++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(visits().length, 1, JSON.stringify(speedVisits)); const [{ body, headers }] = visits();
    assert.equal(body.device, 'computer'); assert(body.load > 0, JSON.stringify(body));
    assert(!JSON.stringify(body).includes(organizationId)); assert(!headers.some(name => ['cookie', 'authorization', 'referer', 'x-forwarded-for'].includes(name)), headers.join(' '));
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${origin}/admin/speed`); await page.getByText('Too few visits', { exact: true }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); await page.screenshot({ path: resolve(artifacts, `admin-speed-${width}.png`), fullPage: true });
    }
  });
  await check('plans and invoices: a late one is plain to both sides and takes nothing away', async () => {
    operatorBilling = true;
    try {
      for (const width of [390, 1366]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${origin}/organizations/${organizationId}/billing`);
        await page.getByText('Late', { exact: true }).filter({ visible: true }).waitFor();
        await page.getByText('Nobody loses access', { exact: false }).filter({ visible: true }).waitFor();
        await page.screenshot({ path: resolve(artifacts, `billing-${width}.png`), fullPage: true });
        await page.goto(`${origin}/admin/billing`);
        await page.getByRole('heading', { name: 'Invoices', exact: true }).waitFor();
        await page.screenshot({ path: resolve(artifacts, `admin-billing-${width}.png`), fullPage: true });
      }
      const before = mutations.length;
      await page.getByText('Paid or cancel AL-000002', { exact: true }).filter({ visible: true }).click();
      await page.getByRole('button', { name: 'Cancel invoice', exact: true }).waitFor();
      assert.equal(mutations.length, before);
    } finally { operatorBilling = false; await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('test apps: the settings can be copied, and a waiting one says so', async () => {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${origin}/apps/manage/tests`);
      await page.getByRole('button', { name: 'Make test app', exact: true }).waitFor();
      await page.screenshot({ path: resolve(artifacts, `test-apps-${width}.png`), fullPage: true });
    }
    const list = page.getByRole('region', { name: 'Your test apps' });
    await list.getByText('Getting ready', { exact: true }).waitFor(); await list.getByText('Ready', { exact: true }).waitFor();
    assert((await list.locator('code').first().innerText()).includes('OIDC_CLIENT_ID=test-0123456789abcdef'));
    assert.equal(await list.getByRole('button', { name: 'End test app Shop (test)', exact: true }).count(), 1);
  });
  await check('requests for your apps: each app leads to its answers, and the email choice says what happens', async () => {
    try {
      for (const width of [320, 390, 1366]) {
        await page.setViewportSize({ width, height: 900 });
        for (const [state, choice] of Object.entries({ off: { on: false, sending: true, failed: false }, on: { on: true, sending: false, failed: false }, stopped: { on: true, sending: true, failed: true } })) {
          Object.assign(requestEmail, choice);
          await page.goto(`${origin}/apps/manage/requests`);
          await page.getByRole('heading', { name: 'Email about new requests', exact: true }).waitFor();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${state} ${width}`);
          await page.screenshot({ path: resolve(artifacts, `app-requests-${state}-${width}.png`), fullPage: true });
        }
      }
      const list = page.getByRole('region', { name: 'Apps with requests' });
      assert.equal(await list.getByRole('link', { name: `Answer 2 people for ${ownedApp.name}`, exact: true }).getAttribute('href'), `/apps/manage/${appId}/grants#asked`);
      assert.equal(await list.getByRole('link', { name: `Answer 1 service or AI agent for ${ownedApp.name}`, exact: true }).getAttribute('href'), `/apps/manage/${appId}/agents`);
      await page.getByRole('button', { name: 'Turn on again', exact: true }).waitFor();
      Object.assign(requestEmail, { on: true, failed: false });
      const before = mutations.length;
      await page.goto(`${origin}/apps/manage/requests`); await page.getByRole('button', { name: 'Turn off', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Turn off', exact: true }).click();
      await page.getByText('Emails about new requests are off.', { exact: false }).filter({ visible: true }).waitFor();
      assert.deepEqual(mutations.slice(before).map(item => item.body), [{ on: false }]);
      await page.goto(`${origin}/apps/manage`); await page.getByRole('link', { name: 'See them', exact: true }).waitFor();
    } finally { Object.assign(requestEmail, { on: false, sending: true, failed: false }); mutations.length = 0; await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('app groups: live and test versions are shown together, and another app can join', async () => {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${origin}/apps/manage/groups`);
      await page.screenshot({ path: resolve(artifacts, `app-groups-${width}.png`), fullPage: true });
    }
    // While the page streams in, its content is briefly in the document twice, once hidden; a region is found only when shown.
    await page.getByRole('region', { name: 'Your groups' }).getByText('Change Shop test', { exact: true }).click();
    assert.equal(await page.getByRole('combobox', { name: 'Version of Shop test', exact: true }).inputValue(), 'test');
    await page.getByRole('button', { name: 'Add Shop phone app', exact: true }).waitFor();
  });
  await check('app support: the contact an app gave is shown beside AccessLobby help, and an unknown app still gets help', async () => {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${origin}/apps/manage/${appId}/support`);
      await page.screenshot({ path: resolve(artifacts, `app-support-${width}.png`), fullPage: true });
      await page.goto(`${origin}/help/app/${ownedApp.clientId}`);
      await page.screenshot({ path: resolve(artifacts, `app-help-${width}.png`), fullPage: true });
    }
    await page.getByRole('heading', { name: `Help signing in to ${ownedApp.name}`, exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'help@shop.com', exact: true }).getAttribute('href'), 'mailto:help@shop.com');
    await page.goto(`${origin}/help/app/not-registered`);
    await page.getByRole('heading', { name: 'Help signing in', exact: true }).waitFor();
    await page.getByRole('link', { name: 'get sign-in help', exact: true }).waitFor();
  });
  await check('a permission is never chosen in advance, both answers look equal, and stopping is confirmed', async () => {
    try {
      empty = true; await page.goto(`${origin}/apps/sharing`); await page.getByRole('heading', { name: 'You share nothing with outside companies' }).waitFor(); empty = false;
      await page.goto(origin + sharingUrl);
      const allow = page.getByRole('button', { name: 'Allow', exact: true }), refuse = page.getByRole('button', { name: 'Don’t allow', exact: true });
      await allow.waitFor();
      for (const line of sharingScreen.wording.split('\n')) await page.getByText(line, { exact: true }).waitFor();
      assert.equal(await page.getByRole('checkbox').count(), 1); assert.equal(await page.getByRole('checkbox').isChecked(), false);
      const look = button => button.evaluate(el => { const style = getComputedStyle(el), box = el.getBoundingClientRect();
        return [style.color, style.backgroundColor, style.backgroundImage, style.borderColor, style.fontWeight, style.fontSize, Math.round(box.width), Math.round(box.height)].join('|'); });
      assert.equal(await look(allow), await look(refuse), 'Allow and Don’t allow look the same');
      await page.screenshot({ path: resolve(artifacts, 'permission-desktop.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: resolve(artifacts, 'permission-phone.png'), fullPage: true }); await page.setViewportSize({ width: 1366, height: 900 });
      await refuse.click(); await page.waitForURL('**/apps/sharing?notice=refused');
      assert.deepEqual(mutations.at(-1).body, { requestId: otherId, wordingHash: 'a'.repeat(64), choice: 'refused', name: false, email: false, organizationId: null });
      await page.goto(origin + sharingUrl); assert.equal(await page.getByLabel('Organization to share (optional)').inputValue(), '', 'No organization is chosen in advance');
      await page.getByLabel('Organization to share (optional)').selectOption(organizationId); await allow.click(); await page.waitForURL('**/apps/sharing?notice=allowed');
      assert.deepEqual(mutations.at(-1).body, { requestId: otherId, wordingHash: 'a'.repeat(64), choice: 'allowed', name: false, email: true, organizationId });
      await page.screenshot({ path: resolve(artifacts, 'sharing-desktop.png'), fullPage: true });
      const before = mutations.length, stop = page.getByRole('button', { name: /^Stop sharing/ }).first();
      await stop.click(); await page.getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(mutations.length, before, 'Cancelling sends nothing');
      await stop.click(); await page.getByRole('button', { name: 'Confirm change' }).click(); await page.waitForURL('**/apps/sharing?notice=withdrawn');
      assert.equal(mutations.at(-1).path, `/v1/sharing-permissions/${sharingApp}/orders/withdrawal`);
    } finally { empty = false; mutations.length = 0; }
  });
  await check('an answer given while signing in to an outside app leads back to that sign-in only', async () => {
    try {
      const back = `${apiOrigin}/interaction/abcdefghij_-1/permission`;
      await page.route(back, route => route.fulfill({ contentType: 'text/html', body: '<h1>Outside sign-in</h1>' }));
      await page.goto(`${origin}${sharingUrl}?continue=abcdefghij_-1`);
      assert.equal(await page.getByRole('link', { name: /privacy notice/ }).getAttribute('href'), 'https://shop.example.test/privacy');
      await page.getByRole('button', { name: 'Don’t allow', exact: true }).click(); await page.waitForURL(back);
      await page.getByRole('heading', { name: 'Outside sign-in' }).waitFor(); await page.unroute(back);
      assert.equal((await page.goto(`${origin}/apps/sharing/return?continue=../x`)).status(), 404);
    } finally { mutations.length = 0; }
  });
  await check('a company sends its details, and a reviewer decides with a reference', async () => {
    try {
      empty = true; await page.goto(origin + companyUrl);
      await page.getByLabel('Legal name of the company').fill('Outside Shop Ltd'); await page.getByLabel('Website', { exact: true }).fill('shop.example.test');
      await page.getByLabel('Address of your privacy notice').fill('https://shop.example.test/privacy'); await page.getByLabel('Email address for privacy questions').fill('privacy@shop.example.test');
      await page.screenshot({ path: resolve(artifacts, 'company-start.png'), fullPage: true });
      await page.getByRole('button', { name: 'Accept and send for review' }).click(); await page.waitForURL(`**${companyUrl}?notice=submitted`);
      assert.deepEqual(mutations.at(-1).body, { legalName: 'Outside Shop Ltd', website: 'shop.example.test', privacyNoticeUrl: 'https://shop.example.test/privacy', privacyContact: 'privacy@shop.example.test', acceptedTerms: 'draft-1' });
      empty = false; await page.setViewportSize({ width: 390, height: 844 }); await page.goto(origin + companyUrl);
      await page.getByRole('heading', { name: 'What Outside sample shop asks for' }).waitFor(); await page.getByText('Ask for something new, or change a request').filter({ visible: true }).click();
      await page.screenshot({ path: resolve(artifacts, 'company-phone.png'), fullPage: true }); await page.setViewportSize({ width: 1366, height: 900 });
      // In the last 60 days of the year the form is open and says by when.
      checkEnds = new Date(Date.now() + 20 * 86_400_000).toISOString(); await page.goto(origin + companyUrl);
      await page.getByText('After that day your apps receive nothing.').waitFor(); await page.getByRole('button', { name: 'Accept and send for review' }).waitFor();
      await page.screenshot({ path: resolve(artifacts, 'company-reminder.png'), fullPage: true });
      operatorAgents = operatorOpens = true; await page.goto(`${origin}/admin/outside-companies`);
      await page.getByRole('heading', { name: 'Yearly checks that end soon' }).waitFor();
      await page.getByRole('link', { name: 'Outside companies', exact: true }).waitFor(); await page.getByText('Decide', { exact: true }).first().click();
      await page.getByLabel('Change reference').first().fill('ticket:123'); await page.screenshot({ path: resolve(artifacts, 'company-review.png'), fullPage: true });
      const before = mutations.length; await page.getByRole('button', { name: 'Approve', exact: true }).first().click(); assert.equal(mutations.length, before, 'Approving asks first');
      await page.getByRole('button', { name: 'Confirm change' }).click(); await page.waitForURL('**/admin/outside-companies?notice=approved');
      assert.deepEqual(mutations.at(-1), { ...mutations.at(-1), path: `/v1/admin/company-checks/${otherId}/decision`, body: { decision: 'approved', reference: 'ticket:123' } });
      const card = name => page.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
      await card('Sample app 3').getByText('Still missing: a completed company check, proof of its website.').waitFor();
      await card('Sample app 3').getByText('Open this app', { exact: true }).first().click(); assert.equal(await card('Sample app 3').getByRole('button', { name: 'Open this app' }).isDisabled(), true);
      await card('Sample app 2').getByText('Open this app', { exact: true }).first().click(); await card('Sample app 2').getByLabel('Change reference').first().fill('ticket:124');
      await page.screenshot({ path: resolve(artifacts, 'outside-apps-review.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: resolve(artifacts, 'outside-apps-review-phone.png'), fullPage: true });
      await card('Sample app 2').getByRole('button', { name: 'Open this app' }).click(); await page.getByRole('button', { name: 'Confirm change' }).click(); await page.waitForURL('**/admin/outside-companies?notice=activate');
      assert.deepEqual(mutations.at(-1).body, { decision: 'activate', reference: 'ticket:124', expectedVersion: '3' });
    } finally { empty = false; operatorAgents = operatorOpens = false; mutations.length = 0; await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('a company sees who stopped by private ID and states what it deleted', async () => {
    try {
      empty = true; await page.goto(origin + stoppedUrl); await page.getByRole('heading', { name: 'Nothing to delete' }).waitFor(); empty = false;
      await page.goto(origin + companyUrl); await page.getByText('2 deletions to confirm. 1 late.').waitFor(); await page.getByRole('link', { name: 'See who stopped and what to delete' }).click(); await page.waitForURL(`**${stoppedUrl}`);
      await page.getByRole('checkbox', { name: /^alx_a/ }).check(); await page.getByRole('checkbox', { name: /^alx_d/ }).check();
      await page.screenshot({ path: resolve(artifacts, 'stopped-desktop.png'), fullPage: true });
      await page.getByRole('button', { name: 'We deleted the chosen ones' }).click(); await page.getByRole('button', { name: 'Confirm change' }).click(); await page.waitForURL(`**${stoppedUrl}?notice=confirmed`);
      assert.deepEqual(mutations.at(-1).body, { stops: [{ applicationId: sharingApp, purposeCode: 'orders', version: 1, organizationAnswer: 0, stay: null, subject: stop.subject },
        { applicationId: sharingApp, purposeCode: 'orders', version: 5, organizationAnswer: 0, stay: 'd'.repeat(32), subject: `alx_${'d'.repeat(43)}` }] });
    } finally { empty = false; mutations.length = 0; }
  });
  await check('an organization accepts an outside app, then separately allows or refuses work details', async () => {
    try {
      empty = true; await page.goto(origin + workUrl); await page.getByRole('heading', { name: 'No outside apps yet' }).waitFor(); empty = false;
      await page.goto(origin + workUrl); await page.getByRole('heading', { name: 'Offered sample app' }).waitFor();
      await page.screenshot({ path: resolve(artifacts, 'work-apps-desktop.png'), fullPage: true });
      await page.getByRole('button', { name: 'Decline', exact: true }).click(); await page.waitForURL(`**${workUrl}?notice=decline`);
      await page.getByLabel('Your workspace’s name in the app').fill('clinic-42'); await page.getByRole('button', { name: 'Accept the app' }).click(); await page.waitForURL(`**${workUrl}?notice=accept`);
      assert.deepEqual(mutations.at(-1).body, { expectedRevision: '1', decision: 'accept', workspaceBindingRef: 'clinic-42' });
      await page.getByRole('button', { name: 'Allow', exact: true }).click(); await page.waitForURL(`**${workUrl}?notice=allowed`);
      assert.deepEqual(mutations.at(-1).body, { applicationId: sharingApp, purposeCode: 'orders', requestId: otherId, wordingHash: 'b'.repeat(64), choice: 'allowed' });
    } finally { empty = false; mutations.length = 0; }
  });
  await check('a service or AI agent is registered, read and stopped only on purpose', async () => {
    empty = true;
    try { await page.goto(`${origin}/apps/manage/agents`); await page.getByRole('heading', { name: 'No services or agents yet' }).waitFor(); } finally { empty = false; }
    await page.goto(`${origin}/apps/manage/agents`);
    await page.getByRole('link', { name: 'Sample organization', exact: true }).and(page.locator('[aria-current="true"]')).waitFor();
    await page.screenshot({ path: resolve(artifacts, 'agents-desktop.png'), fullPage: true });
    await page.getByLabel('Name', { exact: true }).fill('Weekly report writer');
    await page.getByLabel('What it does and why').fill('Writes the weekly report.');
    await page.getByLabel('Owned sample app').selectOption('read');
    await page.getByText('For a platform that runs many shops or sites').filter({ visible: true }).click();
    await page.getByLabel('It may ask for sign-in for new shops').check();
    await page.screenshot({ path: resolve(artifacts, 'agents-new-shops-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'The open choice fits a small phone');
    await page.screenshot({ path: resolve(artifacts, 'agents-new-shops-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole('button', { name: 'Register', exact: true }).click();
    await page.waitForURL(`**/apps/manage/agents/${agentId}?notice=created`);
    assert.deepEqual(mutations.at(-1).body, { kind: 'service', name: 'Weekly report writer', purpose: 'Writes the weekly report.', days: 90, organizationId, applications: [{ id: appId, access: 'read' }], requestsApps: true });
    await page.getByRole('heading', { name: 'New shops and sites' }).waitFor();
    await page.getByRole('button', { name: 'Take responsibility' }).waitFor();
    await page.screenshot({ path: resolve(artifacts, 'agent-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: resolve(artifacts, 'agent-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
    const before = mutations.length, stop = page.getByRole('button', { name: 'Stop it for good' });
    await stop.click(); await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(mutations.length, before, 'Cancelling sends nothing');
    await stop.click(); await page.getByRole('button', { name: 'Confirm change' }).click();
    await page.waitForURL(`**/apps/manage/agents/${agentId}?notice=stopped`);
    assert.deepEqual(mutations.at(-1), { path: `/v1/machine-identities/${agentId}/stop`, method: 'POST', body: { confirm: true } });
    assert.equal(await stop.count(), 0); assert.equal(await page.getByLabel(/public key/i).count(), 0);
    agentStopped = false;
    operatorAgents = true;
    try {
      await page.goto(`${origin}/admin/agents`);
      await page.getByText('Decide', { exact: true }).filter({ visible: true }).click();
      await page.getByRole('button', { name: 'Approve', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Stop it for good' }).count(), 0, 'A reviewer cannot stop');
      await page.screenshot({ path: resolve(artifacts, 'admin-agents-desktop.png'), fullPage: true });
    } finally { operatorAgents = false; mutations.length = 0; }
  });
  await check('an agent is let into someone else’s app and acts for a person only on purpose', async () => {
    const nothing = [['/apps/agents', 'No agent acts for you'], [`/apps/manage/${appId}/agents`, 'Nobody has asked'], ['/apps/record', 'Nothing shared yet']];
    empty = true;
    try {
      for (const [path, heading] of nothing) { await page.goto(origin + path); await page.getByRole('heading', { name: heading }).waitFor(); }
      await page.goto(`${origin}/apps/manage/${appId}/market`); await page.getByText('There are not enough other apps on AccessLobby yet').filter({ visible: true }).waitFor();
      assert.equal(await page.getByText('Not enough apps yet').filter({ visible: true }).count(), 3);
    } finally { empty = false; }
    await page.goto(`${origin}/apps/manage/agents/${agentId}`);
    await page.getByLabel('The app’s client ID').fill('shop-invoices'); await page.getByRole('button', { name: 'Ask the owner' }).click();
    await page.waitForURL(`**/apps/manage/agents/${agentId}?notice=app_requested`);
    assert.deepEqual(mutations.at(-1).body, { clientId: 'shop-invoices', access: 'read' });
    await page.goto(`${origin}/apps/manage/${appId}/agents`);
    await page.getByLabel('What it may do').waitFor();
    assert.equal(await page.getByLabel('What it may do').inputValue(), 'read', 'The lower access is chosen first');
    await page.getByRole('button', { name: 'Allow', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change' }).click();
    await page.waitForURL(`**/apps/manage/${appId}/agents?notice=approved`);
    assert.deepEqual(mutations.at(-1).body, { answer: 'approved', access: 'read', days: 90 });
    await page.goto(`${origin}/apps/agents/${agentId}`);
    await page.getByRole('button', { name: 'Allow', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change' }).click();
    await page.waitForURL(`**/apps/agents/${agentId}?notice=allowed`);
    assert.deepEqual(mutations.at(-1).body, { clientId: 'connected-sample-app', access: 'read', days: 7 });
    await page.goto(`${origin}/apps/agents`);
    await page.getByText('Move the team meeting of 3 January').waitFor();
    await page.getByRole('button', { name: 'Yes, this change' }).click();
    await page.waitForURL(`**/apps/agents/${agentId}?notice=change_allowed`);
    assert.deepEqual(mutations.at(-1), { path: `/v1/account/agent-changes/${personAgent.changes[0].id}/answer`, method: 'POST', body: { answer: 'allowed' } });
    await page.getByRole('button', { name: 'No', exact: true }).click();
    await page.waitForURL(`**/apps/agents/${agentId}?notice=change_refused`);
    await page.getByLabel('What it may do').selectOption('ask');
    await page.getByRole('button', { name: 'Allow', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change' }).click();
    await page.waitForURL(`**/apps/agents/${agentId}?notice=allowed`);
    assert.equal(mutations.at(-1).body.access, 'ask');
    const before = mutations.length;
    await page.getByRole('button', { name: 'Stop it' }).click(); await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(mutations.length, before, 'Cancelling sends nothing');
    await page.getByRole('button', { name: 'Stop it' }).click(); await page.getByRole('button', { name: 'Confirm change' }).click();
    await page.waitForURL(`**/apps/agents/${agentId}?notice=stopped`);
    assert.deepEqual(mutations.at(-1), { path: `/v1/account/agent-permissions/${permissionId}/stop`, method: 'POST', body: { confirm: true } });
    for (const [width, size] of [[1366, 'desktop'], [390, 'phone']]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [index, path] of [...agentPaths, `/apps/manage/agents/${agentId}`].entries()) {
        await page.goto(origin + path); await page.waitForFunction(() => !document.querySelector('.skeleton') && document.querySelectorAll('main').length === 1);
        await page.screenshot({ path: resolve(artifacts, `agent-limits-${index}-${size}.png`), fullPage: true });
      }
    }
    await page.setViewportSize({ width: 1366, height: 900 }); mutations.length = 0;
  });
  await check('an outage never reads as empty, and a refusal never reads as an outage', async () => {
    sectionsUnavailable = true;
    try {
      for (const path of [...agentPaths, '/account', '/contexts', '/apps', '/apps/access', '/apps/connected', '/apps/connected/connected-sample-app/organization', '/apps/enter/stock-room', '/apps/manage', `/apps/manage/${appId}`,
        `/apps/manage/${appId}/grants`, `/apps/manage/${appId}/insights`, '/apps/manage/agents', '/apps/manage/groups', '/apps/manage/tests', '/apps/manage/requests', `/apps/manage/agents/${agentId}`, '/apps/sharing', sharingUrl, companyUrl, stoppedUrl, workUrl, `/apps/manage/${appId}/connection`, `/apps/manage/${appId}/change`, `/apps/manage/${appId}/keys`, `/apps/manage/${appId}/support`, `/apps/manage/${appId}/listing`, '/switch', '/security', '/security/history', `/organizations/${organizationId}`, structure, `${structure}/${unitIds[1]}`]) {
        await page.goto(`${origin}${path}`);
        await page.getByText(/could not be (checked|loaded|confirmed)|cannot be checked/).filter({ visible: true }).first().waitFor();
        await page.getByRole('button', { name: /^(Try|Check) again$/ }).filter({ visible: true }).first().waitFor();
        const text = (await page.locator('#main-content').filter({ visible: true }).allInnerTexts()).join(' ');
        assert.doesNotMatch(text, /No apps listed|No grants|No apps are|not registered|Nobody has signed in|No services or agents|You share nothing|No agent acts for you|Nobody has asked|Nothing waits for you|Nothing shared yet|not enough other apps|Nothing to delete|No outside apps yet|in the past 30 days\./, path);
      }
    } finally { sectionsUnavailable = false; }
    await page.goto(`${origin}/organizations/${otherId}`);
    await page.getByRole('heading', { name: 'You cannot open this organization', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
  });
  await check('operator records say whether they are missing, refused or not checked', async () => {
    try {
      for (const [status, words] of [[404, 'was not found'], [403, 'You cannot open this'], [503, 'could not be checked']]) {
        operatorRecords = status;
        for (const path of [`people/${otherId}`, `people/${otherId}/sessions`, `applications/${appId}`, ...['signup', 'suspension', 'launch', 'logo', 'readiness']
          .map(child => `applications/${appId}/${child}`), `activations/${appId}`]) {
          await page.goto(`${origin}/admin/${path}`);
          await page.getByRole('heading', { name: words }).filter({ visible: true }).first().waitFor();
          assert.equal(await page.getByRole('button', { name: 'Try again', exact: true }).filter({ visible: true }).count(), status === 503 ? 1 : 0, `${status} ${path}`);
        }
      }
    } finally { operatorRecords = 0; }
  });
  await check('a recovery key is shown once, works signed out, warns the person and can be stopped', async () => {
    await page.goto(`${origin}/security/recovery-key`);
    await page.getByRole('button', { name: 'Create recovery key', exact: true }).click();
    await page.getByRole('heading', { name: 'Save your recovery key', exact: true }).waitFor();
    assert.equal(await page.getByText(recoveryKey, { exact: true }).count(), 1);
    assert.doesNotMatch(page.url(), /0000/);
    await page.setViewportSize({ width: 320, height: 800 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'The key fits a 320 px screen');
    await page.screenshot({ path: resolve(artifacts, 'recovery-key-320.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole('button', { name: 'I have saved it', exact: true }).click();
    await page.waitForURL('**/security/recovery-key?notice=key_saved');
    assert.equal(await page.getByText(recoveryKey, { exact: true }).count(), 0);
    const visitor = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    try {
      const lost = await visitor.newPage(); lost.setDefaultTimeout(8000);
      const ask = async value => {
        await lost.goto(`${origin}/recovery/request`);
        await lost.locator('#recovery-key').fill(value); await lost.locator('#recovery-email').fill('new@example.test');
        await lost.getByRole('button', { name: 'Send recovery request', exact: true }).click();
      };
      await ask('not-a-key');
      await lost.getByText('That recovery key was not accepted.').waitFor();
      await ask(recoveryKey);
      await lost.getByRole('heading', { name: 'We have your request', exact: true }).waitFor();
      assert.equal(await lost.getByText(recoveryId, { exact: true }).count(), 1);
      assert.equal(lost.url(), `${origin}/recovery/request`);
      assert.doesNotMatch(await lost.content(), /0000-0000/);
      await lost.screenshot({ path: resolve(artifacts, 'recovery-request-390.png'), fullPage: true });
    } finally { await visitor.close(); }
    recoveryOpen = true;
    await page.goto(`${origin}/account`);
    await page.getByRole('link', { name: 'Review the request', exact: true }).filter({ visible: true }).click();
    await page.getByRole('heading', { name: 'Someone asked to recover this account', exact: true }).waitFor();
    await page.screenshot({ path: resolve(artifacts, 'recovery-open.png'), fullPage: true });
    await page.getByRole('button', { name: 'Stop this recovery', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
    await page.waitForURL('**/security/recovery-key?notice=request_cancelled');
    assert.deepEqual(mutations.at(-1), { path: '/v1/account/recovery/cancel', method: 'POST', body: { requestId: recoveryId } });
    mutations.length = 0;
  });
  await check('operators see one next step for each recovery request', async () => {
    recoveryReview = true;
    try {
      await page.goto(`${origin}/admin/recovery-requests`);
      for (const name of ['Notice sent, start the wait', 'Approve recovery', 'Email changed, complete']) await page.getByRole('button', { name, exact: true }).waitFor();
      await page.screenshot({ path: resolve(artifacts, 'recovery-operator.png'), fullPage: true });
      await page.setViewportSize({ width: 320, height: 800 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.setViewportSize({ width: 1366, height: 900 });
    } finally { recoveryReview = false; }
  });
  const scanAccessibility = async () => {
    await page.addScriptTag({ path: axeSource });
    return await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations.map(item => ({ id: item.id, impact: item.impact, nodes: item.nodes.map(node => ({ selector: node.target, summary: node.failureSummary })) })));
  };
  const bothWidths = async name => {
    for (const width of [1366, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} at ${width}`);
      if (axeSource) assert.deepEqual(await scanAccessibility(), [], name);
      await page.screenshot({ path: resolve(artifacts, `${name}-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1366, height: 900 });
  };
  await check('someone without an organization makes one for an app, decides to share it, and goes back', async () => {
    const before = organizationChoice, choicePage = `${origin}/apps/connected/connected-sample-app/organization`;
    organizationChoice = { organizationId: null, version: 0 }; choiceOrganizations = []; mutations.splice(0);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${choicePage}?type=cooperative`);
      await page.getByRole('button', { name: 'Create organization' }).waitFor();
      assert.equal(await page.getByRole('link', { name: /^Not now, go back to/ }).getAttribute('href'), 'https://sample.example.test/');
      assert.equal(await page.getByLabel('Organization type (optional)').inputValue(), 'cooperative', 'the app suggests the type');
      if (axeSource) assert.deepEqual(await scanAccessibility(), []);
      await page.screenshot({ path: resolve(artifacts, 'organization-for-app-create-phone.png'), fullPage: true });
      await page.locator('summary').filter({ hasText: 'Share no organization with this app', visible: true }).click();
      await page.getByRole('button', { name: 'Share none' }).click();
      await page.getByRole('main').getByText('sees none of your organizations.', { exact: false }).waitFor();
      assert.deepEqual(mutations.splice(0).at(-1).body, { expectedVersion: 0, organizationId: null });
      organizationChoice = { organizationId: null, version: 0 };
      await page.goto(`${choicePage}?type=cooperative`);
      await page.getByRole('button', { name: 'Create organization' }).waitFor();
      await page.getByLabel('Organization type (optional)').selectOption('business');
      await page.getByLabel('Organization name').fill('Ama Stores');
      await page.getByRole('button', { name: 'Create organization' }).click();
      await page.waitForURL(`${choicePage}?type=business&created=${otherId}`);
      assert.equal(mutations.at(-1).body.organizationType, 'business', 'the person decides the type');
      assert.equal(mutations.length, 1, 'creating shares nothing');
      assert.equal(await page.getByRole('radio', { name: /^Ama Stores/ }).isChecked(), true);
      if (axeSource) assert.deepEqual(await scanAccessibility(), []);
      await page.screenshot({ path: resolve(artifacts, 'organization-for-app-share-phone.png'), fullPage: true });
      await page.getByRole('button', { name: 'Save choice' }).click();
      await page.waitForURL(`${choicePage}?notice=saved`);
      assert.deepEqual(mutations.splice(0).at(-1).body, { expectedVersion: 0, organizationId: otherId });
      assert.equal(await page.getByRole('link', { name: /^Return to Connected sample app/ }).getAttribute('href'), 'https://sample.example.test/');
      await page.screenshot({ path: resolve(artifacts, 'organization-for-app-return-phone.png'), fullPage: true });
      await page.setViewportSize({ width: 1366, height: 900 });
      organizationChoice = { organizationId: null, version: 0 }; choiceOrganizations = [];
      await page.goto(`${choicePage}?type=supplier`);
      await page.getByRole('button', { name: 'Create organization' }).waitFor();
      assert.equal(await page.getByLabel('Organization type (optional)').inputValue(), '', 'an unknown type is ignored');
      await page.screenshot({ path: resolve(artifacts, 'organization-for-app-create-desktop.png'), fullPage: true });
    } finally { organizationChoice = before; choiceOrganizations = null; mutations.splice(0); await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('new owner: an administrator confirms with a second step, asks, proves and waits', async () => {
    const path = `/organizations/${organizationId}/new-owner`, requestPath = `/v1/organizations/${organizationId}/owner-request`; mutations.length = 0;
    organizationRole = 'administrator'; ownerTwoStep = false;
    try {
      await page.goto(`${origin}/organizations/${organizationId}?section=settings`);
      await page.locator('summary').filter({ hasText: 'Membership and ownership rules' }).click();
      await page.getByRole('link', { name: 'Ask to become an owner', exact: true }).click(); await page.waitForURL(`**${path}`);
      assert.equal(await page.getByRole('link', { name: 'Confirm it is you', exact: true }).getAttribute('href'), `/auth/login?${new URLSearchParams({ intent: 'confirm', returnTo: path })}`);
      assert.equal(await page.getByRole('button', { name: 'Send request', exact: true }).count(), 0);
      ownerTwoStep = true; await page.reload();
      await page.getByLabel('Change the DNS records of orders.shop-of-accra.com (Owned sample app)', { exact: true }).check();
      await bothWidths('new-owner-ask');
      await page.getByRole('button', { name: 'Send request', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
      await page.waitForURL(`**${path}?notice=asked`);
      assert.deepEqual(mutations.at(-1), { path: requestPath, method: 'POST', body: { website: appId } });
      await page.getByText('_accesslobby-owner.orders.shop-of-accra.com', { exact: true }).waitFor();
      await bothWidths('new-owner-proof');
      await page.getByRole('button', { name: 'Check the record', exact: true }).click(); await page.waitForURL(`**${path}?notice=proven`);
      await page.getByText('Next, an AccessLobby operator writes to the owner.').waitFor();
      ownerRequest = { ...ownerRequest, status: 'waiting', notifiedAt: recordedAt, waitEndsAt: '2099-01-01T00:00:00.000Z' }; await page.goto(origin + path);
      await page.getByText('You have nothing to do now.').waitFor();
      ownerRequest = { ...ownerFacts({ proof: { kind: 'contact', target: 'billing' } }), askedByYou: true, attemptsLeft: 4, dns: null, actions: ['enter_code', 'withdraw'] }; await page.reload();
      await page.getByLabel('Code from the email', { exact: true }).waitFor(); await bothWidths('new-owner-code');
    } finally { organizationRole = 'owner'; ownerRequest = null; ownerTwoStep = true; mutations.length = 0; }
  });
  await check('new owner: another administrator can stop it, and an earlier owner can undo it', async () => {
    try {
      const asked = { ...ownerFacts({ askedBy: otherId }), askedByYou: false, attemptsLeft: 5, dns: null };
      organizationRole = 'administrator'; ownerNews = 'asked'; ownerRequest = { ...asked, actions: ['object'] };
      await page.goto(`${origin}/account`); await page.getByRole('alert').filter({ hasText: 'Someone asks to become an owner of Sample organization' }).waitFor();
      await page.getByRole('link', { name: 'Review the request', exact: true }).filter({ visible: true }).click();
      await page.getByRole('heading', { name: 'Someone asks to become an owner', exact: true }).waitFor(); await bothWidths('new-owner-stop');
      await page.getByRole('button', { name: 'Stop this request', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
      await page.waitForURL('**/new-owner?notice=object'); assert.equal(mutations.at(-1).body.action, 'object');
      organizationRole = 'owner'; ownerNews = 'new_owner';
      ownerRequest = { ...asked, status: 'completed', provenAt: recordedAt, completedAt: recordedAt, closedAt: recordedAt, undoUntil: '2099-01-01T00:00:00.000Z', actions: ['undo'] };
      await page.goto(`${origin}/organizations/${organizationId}`); await page.getByRole('alert').filter({ hasText: 'There is a new owner at Sample organization' }).waitFor();
      await page.goto(`${origin}/organizations/${organizationId}/new-owner`); await page.getByRole('heading', { name: 'There is a new owner', exact: true }).waitFor(); await bothWidths('new-owner-undo');
      await page.getByRole('button', { name: 'Undo this', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
      await page.waitForURL('**/new-owner?notice=undo'); assert.equal(mutations.at(-1).body.action, 'undo');
    } finally { organizationRole = 'owner'; ownerRequest = null; ownerNews = null; mutations.length = 0; }
  });
  await check('new owner: operators see one next step for each request', async () => {
    ownerReview = true;
    try {
      await page.goto(`${origin}/admin/owner-requests`);
      for (const name of ['Code sent', 'Message sent, start the wait', 'Approve new owner']) await page.getByRole('button', { name, exact: true }).waitFor();
      await bothWidths('new-owner-operator');
    } finally { ownerReview = false; }
  });
  await check('managers: the organization is told what is missing, and an administrator can say that they are leaving', async () => {
    try {
      managersNeeded = { missing: 1, dueAt: '2099-01-20T00:00:00.000Z', appsPaused: false, oneOwner: true };
      await page.goto(`${origin}/organizations/${organizationId}`); await page.locator('#notices').getByText('This organization needs').waitFor(); await bothWidths('managers-missing');
      managersNeeded = { missing: 0, dueAt: null, appsPaused: false, oneOwner: true };
      organizationRole = 'administrator'; mutations.length = 0;
      await page.goto(`${origin}/organizations/${organizationId}/members/change?change=remove&person=${personId}`);
      await page.getByRole('heading', { name: 'You cannot leave yet', exact: true }).waitFor(); await bothWidths('managers-leaving');
      await page.getByRole('button', { name: 'Say that I am leaving', exact: true }).click(); await page.waitForURL('**&notice=announced');
      assert.deepEqual(mutations.at(-1), { path: `/v1/organizations/${organizationId}/leaving`, method: 'POST', body: { announce: true } });
      await page.getByRole('button', { name: 'I am staying after all', exact: true }).click(); await page.waitForURL('**&notice=stays');
    } finally { organizationRole = 'owner'; managersNeeded = null; leavesFrom = null; mutations.length = 0; }
  });
  await check('second owner: reminders name the day of the freeze, and a frozen organization shows only the way out', async () => {
    try {
      // `main`: a section that arrives late is for a moment in the page twice, once hidden outside it.
      secondOwner = { owners: 1, dueAt: '2099-01-20T00:00:00.000Z' };
      await page.goto(`${origin}/contexts`); await page.getByRole('main').getByText('Needs a second owner by').waitFor(); await bothWidths('second-owner-list');
      await page.getByRole('link', { name: 'What to do: Sample organization' }).click();
      await page.locator('#notices').getByText('If not, it is frozen that day').waitFor(); await bothWidths('second-owner-notice');
      managersNeeded = { missing: 2, dueAt: '2098-12-01T00:00:00.000Z', appsPaused: false, oneOwner: true };
      await page.reload(); await page.locator('#notices').getByText('2 more administrators').waitFor();
      assert.match(await page.locator('#notices').innerText(), /Still missing:\s+2 more administrators[\s\S]+A second owner/, 'one list, the first date first');
      await bothWidths('owners-and-managers-missing'); managersNeeded = null;
      await page.goto(`${origin}/account`); await page.getByRole('main').getByText('1 organization', { exact: true }).waitFor();
      assert.equal(await page.getByText('Sample organization is frozen').count(), 0, 'far from the date the first page stays quiet');
      secondOwner = { owners: 1, dueAt: new Date(Date.now() + 9 * 86_400_000).toISOString() };
      await page.reload(); await page.getByRole('main').getByText('Sample organization is frozen on').waitFor(); await bothWidths('second-owner-account');
      organizationRole = 'administrator';
      await page.goto(`${origin}/organizations/${organizationId}`); await page.locator('#notices').getByText('Only an owner can choose them').waitFor();
      organizationRole = 'owner'; secondOwner = null; ownersFrozen = true; mutations.length = 0;
      await page.goto(`${origin}/account`); await page.getByRole('main').getByText('Sample organization is frozen until').waitFor();
      await page.goto(`${origin}/contexts`); await page.getByRole('main').getByText('Frozen', { exact: true }).waitFor(); await bothWidths('frozen-list');
      await page.getByRole('link', { name: 'Add a second owner: Sample organization' }).click();
      await page.getByRole('heading', { name: 'This organization is frozen', exact: true }).waitFor();
      await page.getByRole('heading', { name: 'Invite by email', exact: true }).waitFor(); await bothWidths('frozen-owner');
      assert.equal(await page.getByText('Invite several people at once').count(), 0);
      await page.getByText('It does not make anyone a legal owner or cofounder.').first().waitFor();
      await page.getByRole('button', { name: /^Make owner: Ama/ }).click(); await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
      await page.waitForURL('**?notice=role');
      assert.deepEqual(mutations.at(-1).body, { role: 'owner', expectedRole: 'administrator' });
      for (const [role, text] of [['administrator', 'ask to become an owner'], ['member', 'Ask an owner of the organization.']]) {
        organizationRole = role; await page.goto(`${origin}/organizations/${organizationId}`); await page.getByRole('main').getByText(text).waitFor(); await bothWidths(`frozen-${role}`);
        assert.equal(await page.getByRole('button', { name: /^Make owner/ }).count(), 0);
      }
    } finally { organizationRole = 'owner'; managersNeeded = null; secondOwner = null; ownersFrozen = false; mutations.length = 0; }
  });
  await check('the console opens with what waits for an operator, and never hides a failed check', async () => {
    recoveryReview = true;
    try {
      operatorWaiting = { recovery: 2, owners: 1, reports: 1 };
      await page.goto(`${origin}/admin`);
      const card = page.locator('.surface-card').filter({ has: page.getByRole('heading', { name: 'Waiting for an operator' }) });
      assert.deepEqual(await card.getByRole('link').allTextContents(), ['Recovery requests: 2', 'New owner requests: 1', 'Reported invitations: 1']);
      await card.getByText('The first closes by itself on').waitFor();
      await page.screenshot({ path: resolve(artifacts, 'operator-waiting.png'), fullPage: true });
      await page.setViewportSize({ width: 320, height: 800 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (axeSource) assert.deepEqual(await scanAccessibility(), []);
      await page.setViewportSize({ width: 1366, height: 900 });
      operatorWaiting = {};
      await page.reload();
      await page.getByText('needs an operator now.').waitFor();
      operatorWaiting = null;
      await page.reload();
      await page.getByRole('heading', { name: 'Waiting requests could not be checked' }).waitFor();
    } finally { recoveryReview = false; operatorWaiting = null; await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('app changes: a reviewer sees what moves, and can approve only a proved address', async () => {
    const row = (over, more = {}) => ({ ...appChange(over), application: { id: appId, clientId: ownedApp.clientId, name: ownedApp.name, organization: 'Sample organization', people: 48 },
      requestedBy: organizationId, yours: false, canDecide: true, ...more });
    try {
      waitingChanges = [row({ id: permissionId, proof: { ...appChange().proof, checkedAt: recordedAt } }), row({ to: { ...changeFrom, admission: 'grant_required' }, proof: null, id: offerId }), row(),
        row({ id: organizationId, status: 'approved', reviewedAt: recordedAt }, { canDecide: false })];
      for (const width of [320, 390, 1366]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${origin}/admin/changes`);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `App changes fit at ${width}`);
        await page.screenshot({ path: resolve(artifacts, `operator-app-changes-${width}.png`), fullPage: true });
      }
      assert.equal(await page.getByRole('button', { name: 'Approve change', exact: true }).count(), 2);
      assert.equal(await page.getByText('Decline this request', { exact: true }).count(), 3);
      if (axeSource) assert.deepEqual(await scanAccessibility(), []);
      waitingChanges = []; await page.reload();
      await page.getByRole('heading', { name: 'Nothing is waiting' }).waitFor();
    } finally { waitingChanges = null; await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('people agree to the exact terms shown, and an operator publishes a version', async () => {
    const both = async name => {
      for (const scheme of ['light', 'dark']) for (const width of [320, 390, 1366]) {
        await page.emulateMedia({ colorScheme: scheme }); await page.setViewportSize({ width, height: 900 });
        // Colours fade when the scheme changes; measure them once they have settled. A loading placeholder
        // pulses for ever, and evaluate has no time limit, so wait for it to go and never for its animation.
        // The fades take under a second. Go on after 3: one that never ends would hang the whole run, and the check below still judges the page.
        await page.waitForFunction(() => !document.querySelector('.skeleton'));
        await page.evaluate(() => Promise.race([new Promise(done => setTimeout(done, 3000)), Promise.all(document.getAnimations()
          .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
          .map(animation => animation.finished.catch(() => {})))]));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} at ${width}`);
        if (axeSource) assert.deepEqual(await scanAccessibility(), [], `${name} ${scheme} ${width}`);
        if (scheme === 'light' || width === 390) await page.screenshot({ path: resolve(artifacts, `terms-${name}-${scheme}-${width}.png`), fullPage: true });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    };
    try {
      await page.goto(`${origin}/account`); await page.waitForFunction(() => !document.querySelector('.skeleton'));
      assert.equal(await page.getByText('Our terms have changed').count(), 0, 'nobody is asked before a version is published');
      await page.goto(`${origin}/identity/terms`); await page.getByRole('heading', { name: 'Nothing to agree to' }).waitFor();
      terms = 'waiting';
      await page.goto(`${origin}/account`); await page.waitForFunction(() => !document.querySelector('.skeleton'));
      await page.getByText('Our terms have changed').filter({ visible: true }).waitFor(); await both('notice');
      await page.getByRole('link', { name: 'Read the terms', exact: true }).filter({ visible: true }).click();
      await page.getByRole('heading', { name: 'Version 2.0', exact: true }).waitFor(); await both('waiting');
      await page.getByRole('button', { name: 'I agree to these terms', exact: true }).focus(); await page.keyboard.press('Enter');
      await page.waitForURL('**/identity/terms?notice=terms_accepted');
      assert.deepEqual(mutations.at(-1), { path: '/v1/account/terms', method: 'POST', body: { version: '2.0', accept: true } });
      assert.equal(await page.getByRole('button', { name: 'I agree to these terms' }).count(), 0); await both('agreed');
      await page.goto(`${origin}/identity`); await page.getByRole('link', { name: 'See what you agreed to' }).waitFor();
      termsPublished = 'drafts'; await page.goto(`${origin}/admin/legal`);
      await page.getByText('Before you can publish a version').waitFor(); assert.equal(await page.locator('#terms-version').count(), 0);
      termsPublished = []; await page.reload();
      await page.locator('#terms-version').fill('1.0'); await page.locator('#terms-changes').fill('The first published terms.'); await page.locator('#terms-reference').fill('ticket:terms');
      await both('publish');
      await page.getByRole('button', { name: 'Publish this version', exact: true }).click();
      await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
      await page.waitForURL('**/admin/legal?notice=terms_published#terms-versions'); await page.getByText('0 people agreed').waitFor(); await both('published');
      assert.deepEqual(mutations.at(-1), { path: '/v1/admin/terms-versions', method: 'POST', body: { version: '1.0', changes: 'The first published terms.', previous: null, reference: 'ticket:terms' } });
      mutations.length = 0;
    } finally { terms = null; termsPublished = null; await page.emulateMedia({ colorScheme: null }); await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('first visits stay within the page weight budget', async () => {
    // Compressed bytes on a cold cache. Raise a budget only with a reason in the pull request.
    // Baseline 22 December 2026: 166 to 178 KB, of which 147 to 152 KB is script.
    const budget = 200_000;
    for (const path of ['/', '/business', '/products', '/directory', '/directory/lunch-finder', `/directory/organizations/${kitchenId}`, `/organizations/${organizationId}/listing`, '/account', '/apps', '/security', '/security/recovery-key', '/recovery/request']) {
      const cold = await browser.newContext({ serviceWorkers: 'block' });
      if (path !== '/') await cold.addCookies(await context.cookies());
      const visit = await cold.newPage(), requests = [];
      visit.on('requestfinished', request => requests.push(request));
      await visit.goto(`${origin}${path}`, { waitUntil: 'networkidle' });
      const sizes = await Promise.all(requests.map(async request => ({ type: request.resourceType(), bytes: (await request.sizes()).responseBodySize })));
      const total = sizes.reduce((sum, item) => sum + item.bytes, 0), script = sizes.filter(item => item.type === 'script').reduce((sum, item) => sum + item.bytes, 0);
      pageWeights.push({ path, requests: sizes.length, total, script });
      await cold.close();
      assert(total <= budget, `${path} transferred ${total} bytes, budget ${budget}`);
    }
  });
  await check('legal pages keep their contact address readable behind Cloudflare', async () => {
    for (const path of ['/legal/privacy', '/legal/terms']) {
      await page.goto(origin + path);
      const markup = await page.evaluate((source) => {
        const parsed = new DOMParser().parseFromString(source, 'text/html');
        parsed.querySelectorAll('script').forEach((script) => script.remove());
        return parsed.documentElement.outerHTML;
      }, await (await page.request.get(origin + path)).text());
      // Cloudflare replaces an unbroken address, and our script rules block the script that restores it.
      assert.doesNotMatch(markup, /[\w.+-]+@[\w-]+\.\w/, path);
      await page.getByText('support@accesslobby.com').first().waitFor();
    }
  });
  await check('native validation, unsaved guard and request submitter transport', async () => {
    await openAppManagement(page);
    const applicationAccess = page.getByRole('region', { name: 'Application access', exact: true }); await applicationAccess.getByRole('button', { name: 'Save app request', exact: true }).click();
    assert.equal(mutations.length, 0); await page.getByText('Check these fields', { exact: true }).waitFor();
    await applicationAccess.locator('#app-name').fill('New sample app'); await applicationAccess.locator('#app-description').fill('Keeps new sample records.'); await applicationAccess.locator('#app-client').fill('new-sample-app');
    await applicationAccess.locator('#app-callback').fill('https://example.test/auth/callback'); await applicationAccess.locator('#app-logout').fill('https://example.test');
    await applicationAccess.locator('#app-backchannel').evaluate(el => { el.value = 'bad URL'; });
    await applicationAccess.getByRole('button', { name: 'Save app request', exact: true }).click();
    assert.equal(await applicationAccess.locator('details').filter({ has: page.locator('#app-backchannel') }).getAttribute('open'), ''); assert.equal(mutations.length, 0);
    await applicationAccess.locator('#app-backchannel').fill('');
    const guard = page.waitForEvent('dialog'); const leave = page.getByRole('link', { name: 'Back to apps', exact: true }).click();
    const prompt = await guard; assert.match(prompt.message(), /unsaved/); await prompt.dismiss(); await leave; assert.match(page.url(), /apps\/manage$/);
    await applicationAccess.getByRole('button', { name: 'Save app request', exact: true }).click();
    await page.waitForURL('**/apps/manage?notice=requested');
    assert.equal(mutations.length, 1); assert.equal(mutations[0].body.clientId, 'new-sample-app');
    assert.equal(mutations[0].body.description, 'Keeps new sample records.');
    assert.equal(mutations[0].body.backchannelLogoutUri, '');
    assert.equal(mutations[0].body.platform, 'web');
  });
  await check('grant/revoke confirmation preserves the chosen action and prevents duplicate POSTs', async () => {
    await page.getByRole('link', { name: 'Choose who can enter', exact: true }).click();
    await page.waitForURL(`**/apps/manage/${appId}/grants`);
    const revoke = page.getByRole('button', { name: `Revoke entry for Kofi Boateng, ID ${otherId.slice(0, 8)}`, exact: true });
    // NAM-002: the manager reads who it is, and the question before the change says it too.
    await page.getByRole('rowheader', { name: /Kofi Boateng/ }).waitFor();
    // While the next page arrives, the one before it can still stand hidden beside it.
    assert(!(await page.locator('main').filter({ visible: true }).innerText()).includes(otherId), 'a whole person ID stands on the page');
    await revoke.click();
    const dialog = page.getByRole('dialog'); await dialog.waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Escape'); assert.equal(mutations.length, 1);
    await revoke.click();
    await dialog.getByRole('button', { name: 'Confirm change', exact: true }).evaluate(el => {
      const submitter = document.querySelector('button[aria-label="Revoke entry for Kofi Boateng, ID 44444444"]');
      el.click(); submitter.click();
    });
    await page.waitForURL(`**/apps/manage/${appId}/grants?notice=revoked`);
    assert.equal(mutations.length, 2); assert.equal(mutations[1].method, 'DELETE'); assert.equal(mutations[1].path, `/v1/applications/${appId}/grants/${otherId}`);
  });
  await check('a refused person asks an app, sees each answer, and its manager lets them in with one confirmed press', async () => {
    const before = mutations.length, ask = `${origin}/apps/enter/stock-room`;
    await page.goto(ask);
    await page.getByRole('heading', { name: 'Stock room has not let you in yet' }).waitFor();
    if (axeSource) assert.deepEqual(await scanAccessibility(), []);
    await page.screenshot({ path: resolve(artifacts, 'entry-ask.png'), fullPage: true });
    await page.getByLabel('Your name').fill('Ama Mensah'); await page.getByRole('button', { name: 'Ask for access', exact: true }).click();
    await page.waitForURL(`${ask}?notice=asked`);
    await page.getByRole('heading', { name: 'Waiting for an answer' }).waitFor(); await page.getByText('5555-5555').filter({ visible: true }).first().waitFor();
    assert.deepEqual([mutations.at(-1).path, mutations.at(-1).body], ['/v1/entry-requests/stock-room', { name: 'Ama Mensah' }]);
    if (axeSource) assert.deepEqual(await scanAccessibility(), []);
    await page.screenshot({ path: resolve(artifacts, 'entry-waiting.png'), fullPage: true });
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${origin}/apps/manage/${appId}/grants`);
      await page.getByRole('button', { name: /^Let Ama Mensah/ }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (axeSource) assert.deepEqual(await scanAccessibility(), []);
      await page.screenshot({ path: resolve(artifacts, `entry-manager-${width}.png`), fullPage: true });
    }
    await page.getByRole('button', { name: /^Not now for Ama/ }).click(); await page.waitForURL('**/grants?notice=declined');
    await page.goto(ask); await page.getByRole('heading', { name: 'Not now', exact: true }).waitFor();
    entryState = 'waiting'; await page.goto(`${origin}/apps/manage/${appId}/grants`);
    await page.getByRole('button', { name: /^Let Ama Mensah/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true }).click();
    await page.waitForURL('**/grants?notice=granted');
    assert.equal(mutations.at(-1).body.personId, askerId); assert.equal(mutations.length, before + 3);
    await page.goto(ask); await page.getByRole('link', { name: 'Open Stock room' }).waitFor();
    // A question can be found again without its link, and taken back.
    entryState = 'waiting'; await page.goto(`${origin}/apps/access`);
    if (axeSource) assert.deepEqual(await scanAccessibility(), []);
    await page.screenshot({ path: resolve(artifacts, 'entry-my-questions.png'), fullPage: true });
    await page.getByRole('link', { name: /^See or take back/ }).click(); await page.waitForURL(ask);
    await page.getByRole('button', { name: 'Take back my question', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true }).click();
    await page.waitForURL(`${ask}?notice=withdrawn`); await page.getByRole('heading', { name: 'Stock room has not let you in yet' }).waitFor();
    assert.equal(mutations.at(-1).path, '/v1/entry-requests/stock-room/withdraw');
    entryState = 'can_ask'; mutations.length = before;
  });
  await check('a link to a part of a page opens at that part, also behind a placeholder, and lets go when the person scrolls', async () => {
    const size = page.viewportSize();
    const top = id => page.evaluate(name => { const section = document.getElementById(name); return section ? Math.abs(section.getBoundingClientRect().top - (parseFloat(getComputedStyle(section).scrollMarginTop) || 0)) : Infinity; }, id);
    const arrives = async (id, from) => { try { await page.waitForFunction(name => { const section = document.getElementById(name); return section && Math.abs(section.getBoundingClientRect().top - (parseFloat(getComputedStyle(section).scrollMarginTop) || 0)) < 4; }, id, { timeout: 6000 }); }
      catch { assert.fail(`${from} to #${id} stopped ${await top(id)} pixels away`); } };
    try {
      for (const width of [390, 1366]) for (const slow of [0, 700]) for (const [from, to] of [['/two-step', '/identity#account-settings'], ['/privacy', '/identity#your-data'], ['/apps/manage/tests', '/apps/manage#connect']]) {
        await page.setViewportSize({ width, height: 768 }); await page.goto(origin + from);
        identityDelay = slow; await page.locator(`a[href="${to}"]`).filter({ visible: true }).first().click();
        await page.waitForURL(origin + to); await arrives(to.split('#')[1], from);
        identityDelay = 0;
      }
      await page.goto('about:blank'); await page.goto(`${origin}/identity#account-settings`); await arrives('account-settings', 'a typed address');
      // Whoever scrolls away stays where they went.
      await page.mouse.move(600, 400); await page.mouse.wheel(0, -5000); await page.waitForFunction(() => scrollY === 0);
      await page.evaluate(() => document.querySelector('main').append(document.createElement('p'))); await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => scrollY), 0);
    } finally { identityDelay = 0; await page.setViewportSize(size); }
  });
  await check('install, update and connection boxes never cover the end of a page', async () => {
    const before = page.viewportSize();
    for (const [name, path, last] of [['public', '/', '.public-footer a'], ['account', '/account', 'main a, main button']]) for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 800 }); await page.goto(`${origin}${path}`);
      // The browser decides when to offer installing, so send its event until the page listens.
      await page.waitForFunction(() => { dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })); return document.querySelector('.install-offer'); });
      // The update box needs a second release, so its place is checked with a copy of its markup.
      const covered = await page.evaluate(selector => {
        const update = document.createElement('aside'); update.className = 'pwa-update';
        for (const [tag, text] of [['strong', 'Update ready'], ['span', 'A newer version of AccessLobby is available. You stay signed in.'], ['button', 'Update now'], ['button', 'Later']]) update.append(Object.assign(document.createElement(tag), { textContent: text }));
        document.querySelector('.floating-notices').prepend(update);
        document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, document.documentElement.scrollHeight);
        const hit = item => { const box = item.getClientRects()[0]; return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); };
        const ends = [...document.querySelectorAll(selector)].filter(item => item.getClientRects().length && item.checkVisibility()).slice(-3);
        const nav = [...document.querySelectorAll('.mobile-nav > a')].filter(item => item.checkVisibility());
        const boxes = [...document.querySelectorAll('.floating-notices button')];
        return { checked: ends.filter(hit).length, covered: [...ends, ...nav, ...boxes].filter(item => { const top = hit(item); return top && !item.contains(top) && !top.contains(item); }).map(item => item.textContent) };
      }, last);
      assert(covered.checked > 0); assert.deepEqual(covered.covered, [], `${name} at ${width}px`);
      await page.screenshot({ path: resolve(artifacts, `floating-boxes-${name}-${width}.png`) });
    }
    await page.setViewportSize(before);
  });
  await check('organization role UI and destructive actions retain permission boundaries', async () => {
    organizationRole = 'member'; await page.goto(`${origin}/organizations/${organizationId}`);
    assert.equal(await page.getByRole('button', { name: 'Save role', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Create invitation', exact: true }).count(), 0);
    organizationRole = 'owner'; await page.reload();
    // NAM-001: a shared name leads, and the person is asked for theirs once.
    await page.getByLabel('Your name for this organization', { exact: true }).fill('Ama Mensah');
    await page.getByRole('button', { name: 'Show my name', exact: true }).click(); await page.waitForURL('**/organizations/*?notice=member_name');
    assert.deepEqual(mutations.pop().body, { name: 'Ama Mensah' }); assert.equal(await page.getByRole('button', { name: 'Show my name', exact: true }).count(), 0);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.locator('summary').filter({ hasText: 'Change job or role' }).first().click();
    assert(((await page.getByRole('button', { name: 'Save job', exact: true }).first().boundingBox()).height) < 60, 'a button on a member row is squeezed');
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `member-names-${width}.png`), fullPage: true }); }
    // JOB-001: a job form carries when its list was read, and a refused one says that nothing was saved.
    await page.setViewportSize({ width: 390, height: 900 });
    await page.getByRole('button', { name: 'Save job', exact: true }).first().click(); await page.waitForURL('**/apps/people?notice=stale_member_job');
    await page.getByRole('alert').filter({ hasText: 'your change was not saved' }).waitFor(); assert.equal(mutations.pop().body.seenAt, recordedAt);
    await page.screenshot({ path: resolve(artifacts, 'member-job-refused-390.png'), fullPage: true }); await page.goBack();
    await page.goto(`${origin}/organizations/${organizationId}?section=settings`); await page.getByRole('heading', { name: 'Contacts', exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 900 }); await page.screenshot({ path: resolve(artifacts, 'organization-settings-phone.png'), fullPage: true });
    await page.getByRole('navigation', { name: 'Organization', exact: true }).getByRole('link', { name: 'People', exact: true }).click(); await page.waitForURL(`**/organizations/${organizationId}`);
    const remove = page.getByRole('link', { name: `Remove member Kofi Boateng, ID ${otherId.slice(0, 8)}`, exact: true }); await remove.click();
    await page.getByText('They lose “See sales” in Stock app.', { exact: true }).waitFor();
    for (const width of [320, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `member-changes-${width}.png`), fullPage: true }); }
    await page.locator('main').getByRole('link', { name: 'Cancel', exact: true }).click(); await remove.waitFor(); assert.equal(mutations.length, 2);
    await remove.click(); await page.getByRole('button', { name: 'Remove 1 person', exact: true }).dblclick();
    await page.waitForURL(`**/organizations/${organizationId}/leavers?person=${otherId}&notice=removed`); assert.equal(mutations.length, 3);
    for (const [name, state] of [['AccessLobby', 'Closed'], ['Payroll', 'Closed'], ['Stock app', 'Waiting'], ['Studio', 'Cannot confirm']]) {
      await page.locator('.context-list li').filter({ has: page.getByText(name, { exact: true }) }).getByText(state, { exact: true }).waitFor();
    }
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `leavers-${width}.png`), fullPage: true }); }
    assert.deepEqual(mutations[2], { method: 'POST', path: `/v1/organizations/${organizationId}/member-changes`, body: { change: 'remove', people: [{ personId: otherId, expectedRole: 'administrator' }] } });
    await page.goto(`${origin}/organizations/${organizationId}`);
    await page.getByRole('link', { name: 'Leave organization', exact: true }).click();
    await page.getByRole('heading', { name: 'You cannot leave yet', exact: true }).waitFor();
  });
  await check('organizations with the same name, and an invitation from one, can be told apart', async () => {
    sameName = true;
    for (const [name, path] of [['same-name', '/contexts'], ['invitation', `/invitations/${invitationId}`]]) {
      await page.goto(origin + path); await page.getByText('Self-described', { exact: false }).first().waitFor();
      if (name === 'invitation') await page.getByText('Report this invitation', { exact: true }).filter({ visible: true }).click();
      for (const width of [320, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `${name}-${width}.png`), fullPage: true }); }
    }
    await page.getByText('You already belong to a different organization with this name.').waitFor(); sameName = false;
  });
  await check('email invitations: one submission, a confirmed withdrawal and honest delivery states', async () => {
    const list = `${origin}/organizations/${organizationId}?section=email-invitations`, count = mutations.length;
    await page.goto(list);
    await page.getByRole('heading', { name: 'Invite by email', exact: true }).waitFor();
    for (const text of ['We sent the email. If it does not arrive, share the link.', 'Address removed', 'Withdrawn', 'Expired'])
      await page.locator('.context-list').getByText(text).first().waitFor();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: resolve(artifacts, `email-invitations-${width}.png`), fullPage: true });
    }
    await page.getByLabel('Email address', { exact: true }).fill('not-an-address');
    await page.getByRole('button', { name: 'Send invitation', exact: true }).click(); assert.equal(mutations.length, count);
    await page.getByLabel('Email address', { exact: true }).fill('grace@example.test');
    await page.getByRole('button', { name: 'Send invitation', exact: true }).dblclick();
    await page.waitForURL(url => url.searchParams.get('section') === 'email-invitations');
    await page.getByRole('heading', { name: 'Invite by email', exact: true }).waitFor();
    assert.equal(mutations.length, count + 1);
    assert.deepEqual(mutations.at(-1), { path: `/v1/organizations/${organizationId}/email-invitations`, method: 'POST', body: { email: 'grace@example.test', role: 'member' } });
    assert(!page.url().includes('grace'), 'the address reached the page link');
    await page.goto(list); await page.getByText('Invite several people at once', { exact: true }).filter({ visible: true }).click();
    const many = page.getByLabel('Email addresses', { exact: true }), send = page.getByRole('button', { name: 'Send invitations', exact: true });
    await many.fill('ama@example.test\nkofi@example'); await send.click();
    await page.getByRole('alert').filter({ hasText: 'Check “kofi@example”' }).waitFor(); assert.equal(mutations.length, count + 1);
    for (const width of [320, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `invite-many-${width}.png`), fullPage: true }); }
    await many.fill('ama@example.test\nkofi@example.test'); await page.getByText('2 different addresses.', { exact: true }).waitFor(); await send.click();
    await page.getByText('Everyone on your list was invited.', { exact: true }).waitFor(); assert(!page.url().includes('ama'));
    assert.deepEqual(mutations.pop().body, { emails: ['ama@example.test', 'kofi@example.test'], role: 'member' });
    await page.goto(list);
    const withdraw = page.getByRole('button', { name: /^Withdraw invitation for ada/ }); await withdraw.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(mutations.length, count + 1);
    empty = true; await page.goto(list); await page.getByText('You have not invited anyone by email yet.', { exact: true }).waitFor(); empty = false;
    emailDelivery = 'off'; await page.goto(list);
    await page.getByText('AccessLobby can’t send email here yet.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send invitation', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Create invitation link', exact: true }).waitFor(); emailDelivery = 'on';
  });
  await check('staff import: a key shown once and never in the address, confirmed changes, and closed when off', async () => {
    const path = `${origin}/organizations/${organizationId}/staff-import`, count = mutations.length;
    await page.goto(`${origin}/organizations/${organizationId}?section=settings`);
    await page.getByRole('link', { name: 'Staff import', exact: true }).click(); await page.waitForURL(path);
    await page.getByRole('heading', { name: 'Connect your directory', exact: true }).waitFor();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: resolve(artifacts, `staff-import-${width}.png`), fullPage: true });
    }
    await page.getByRole('button', { name: 'Create a key', exact: true }).dblclick();
    const made = page.getByRole('group', { name: 'New key', exact: true }); await made.getByText(staffKey, { exact: true }).waitFor();
    assert.equal(mutations.length, count + 1); assert.equal(page.url(), path);
    assert(await made.evaluate(node => node === document.activeElement), 'focus moves to the new key');
    await page.screenshot({ path: resolve(artifacts, 'staff-import-key-1366.png') });
    await made.getByRole('button', { name: 'I have saved the key', exact: true }).click();
    assert.equal(await page.getByText(staffKey).count(), 0);
    await page.getByRole('button', { name: 'End key', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(mutations.length, count + 1);
    await page.getByRole('button', { name: 'End key', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true }).click();
    await page.waitForURL('**/staff-import?notice=key_ended'); assert.equal(mutations.at(-1).method, 'DELETE');
    await page.getByRole('button', { name: /^Invite again: expired\.person/ }).click(); await page.waitForURL('**/staff-import?notice=invited');
    assert.equal(await page.getByRole('button', { name: /^Invite again: stopped/ }).count(), 0);
    const plain = await context.request.post(`${path}/action`, { headers: { origin }, form: { intent: 'create-key' } });
    assert.match(await plain.text(), new RegExp(staffKey)); assert.match(plain.headers()['cache-control'], /no-store/);
    empty = true; await page.goto(path); await page.getByText('Nobody yet. Connect your directory first.', { exact: true }).waitFor(); empty = false;
    staffImport = 'off'; await page.goto(path); await page.getByRole('heading', { name: 'Staff import is not available', exact: true }).waitFor();
    await page.goto(`${origin}/organizations/${organizationId}?section=settings`); await page.getByRole('heading', { name: 'Contacts', exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Staff import', exact: true }).count(), 0); staffImport = 'on';
  });
  await check('operators turn staff import on and off for one organization', async () => {
    const path = `${origin}/admin/organizations/${organizationId}/staff-import`;
    await page.goto(path); await page.getByLabel('Company email domains', { exact: true }).fill('company.example');
    await page.getByLabel('Change reference', { exact: true }).fill('SAMPLE-1');
    await page.getByRole('button', { name: 'Turn on staff import', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true }).click(); await page.waitForURL('**/staff-import?notice=on');
    assert.deepEqual(mutations.at(-1).body, { status: 'on', domains: ['company.example'], expectedVersion: '0', reference: 'SAMPLE-1' });
    await page.getByRole('heading', { name: 'Turn off', exact: true }).waitFor();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: resolve(artifacts, `admin-staff-import-${width}.png`), fullPage: true });
    }
  });
  await check('operators suspend an organization and lift it again, and its members read why (ORG-003)', async () => {
    const path = `${origin}/admin/organizations/${organizationId}/suspension`, company = `${origin}/organizations/${organizationId}`;
    const look = async name => {
      for (const width of [320, 390, 1366]) {
        await page.setViewportSize({ width, height: 900 });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} at ${width}`);
        await page.screenshot({ path: resolve(artifacts, `${name}-${width}.png`), fullPage: true });
        if (axeSource) assert.deepEqual(await scanAccessibility(), [], `${name} at ${width}`);
      }
    };
    try {
      await page.goto(path); await look('admin-suspend');
      await page.getByLabel('Reason', { exact: true }).selectOption('impersonation');
      await page.getByLabel('Change reference', { exact: true }).fill('CASE-1');
      await page.getByLabel('Type the organization’s name', { exact: true }).fill('Sample organization');
      const before = mutations.length, suspend = page.getByRole('button', { name: 'Suspend organization', exact: true });
      await suspend.click(); await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(mutations.length, before);
      await suspend.click(); await page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true }).click(); await page.waitForURL('**/suspension?notice=suspended');
      assert.deepEqual(mutations.at(-1).body, { status: 'suspended', reason: 'impersonation', reference: 'CASE-1', expectedVersion: '0', confirmationName: 'Sample organization' });
      await page.getByRole('heading', { name: 'Lift the suspension', exact: true }).waitFor(); await look('admin-suspended');

      await page.goto(`${origin}/contexts`); await page.getByRole('link', { name: 'What this means: Sample organization', exact: true }).waitFor(); await look('contexts-suspended');
      await page.goto(company); await page.getByRole('heading', { name: 'This organization is suspended', exact: true }).waitFor();
      await page.getByText('it pretends to be another person or company', { exact: false }).waitFor(); await look('organization-suspended');
      await page.goto(`${company}?error=last_owner`); await page.getByText('Assign another owner before this owner leaves', { exact: false }).waitFor();

      await page.goto(path); await page.getByLabel('Change reference', { exact: true }).fill('CASE-2');
      await page.getByRole('button', { name: 'Lift suspension', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true }).click(); await page.waitForURL('**/suspension?notice=active');
      assert.deepEqual(mutations.at(-1).body, { status: 'active', reason: null, reference: 'CASE-2', expectedVersion: '1', confirmationName: null });
      await page.goto(company); await page.getByRole('heading', { name: 'Members', exact: true }).waitFor();
    } finally { organizationDecisions = []; await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('Security shows a company that can open the account, and disconnects it once confirmed', async () => {
    await page.goto(`${origin}/security`);
    const section = page.getByRole('region', { name: 'Company sign-in', exact: true });
    await section.getByText('Disconnect Acme Ltd', { exact: true }).click();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await section.scrollIntoViewIfNeeded();
      await section.screenshot({ path: resolve(artifacts, `company-sign-in-${width}.png`) });
    }
    await section.getByLabel('Stop Acme Ltd opening my account', { exact: true }).check();
    await section.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(companyLinked, true);
    await section.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm change', exact: true }).click();
    await page.waitForURL('**/security?notice=company_disconnected'); assert.equal(companyLinked, false);
    await page.getByRole('status').filter({ hasText: 'can no longer open your account' }).waitFor();
    assert.equal(await section.count(), 0); companyLinked = true;
  });
  await check('WordPress request transports its platform and exact fixed subdirectory routes', async () => {
    await openAppManagement(page);
    const applicationAccess = page.getByRole('region', { name: 'Application access', exact: true });
    await applicationAccess.locator('#app-platform').selectOption('wordpress');
    await applicationAccess.locator('#app-name').fill('WordPress fixture'); await applicationAccess.locator('#app-description').fill('A shop that runs on WordPress.'); await applicationAccess.locator('#app-client').fill('wordpress-fixture');
    const callback = 'https://wordpress.example.test/gh/wp-login.php?action=al_callback';
    const logout = 'https://wordpress.example.test/gh/wp-login.php?action=al_signed_out';
    const backchannel = 'https://wordpress.example.test/gh/?rest_route=/accesslobby/v1/backchannel-logout';
    await applicationAccess.locator('#app-callback').fill(callback); await applicationAccess.locator('#app-logout').fill(logout);
    await applicationAccess.locator('details').filter({ has: page.locator('#app-backchannel') }).locator('summary').click();
    await applicationAccess.locator('#app-backchannel').fill(backchannel);
    const count = mutations.length;
    await applicationAccess.getByRole('button', { name: 'Save app request', exact: true }).click();
    await page.waitForURL('**/apps/manage?notice=requested');
    assert.equal(mutations.length, count + 1);
    assert.deepEqual({ platform: mutations.at(-1).body.platform, callback: mutations.at(-1).body.redirectUri,
      logout: mutations.at(-1).body.logoutUri, backchannel: mutations.at(-1).body.backchannelLogoutUri },
    { platform: 'wordpress', callback, logout, backchannel });
  });
  await check('an app owner describes the app and chooses to list it publicly', async () => {
    await page.goto(`${origin}/apps/manage/${appId}/listing`);
    await page.getByText('Not listed', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await page.getByLabel('Public directory', { exact: true }).inputValue(), 'false');
    await page.getByLabel('Short description', { exact: true }).fill('Keeps sample records for a sample team.');
    await page.getByLabel('Category', { exact: true }).filter({ visible: true }).selectOption({ label: 'Business and accounting' });
    await page.getByLabel('Public directory', { exact: true }).selectOption('true');
    await page.screenshot({ path: resolve(artifacts, 'listing-form.png'), fullPage: true });
    const count = mutations.length;
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForURL('**/listing?notice=listed');
    await page.getByText('Public', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(mutations.length, count + 1);
    assert.deepEqual(mutations.at(-1).body, { description: 'Keeps sample records for a sample team.', category: 'business', listed: true, expectedVersion: '0' });
    await page.screenshot({ path: resolve(artifacts, 'listing-saved.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: resolve(artifacts, 'listing-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
  });
  await check('an app owner adds a large photo, which the browser makes small, and removes it again', async () => {
    await page.goto(`${origin}/apps/manage/${appId}/listing`);
    // A streamed page is briefly in the document twice, once hidden: text and labels are found only when shown.
    // Noise is the hardest thing to make small.
    const photo = Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 3000; canvas.height = 2000;
      const pen = canvas.getContext('2d'), dots = pen.createImageData(3000, 2000);
      for (let at = 0, seed = 7; at < dots.data.length; at += 4) { seed = (seed * 16807) % 2147483647; const x = at / 4 % 3000; dots.data.set([x / 12 + seed % 40, 90 + seed % 60, 160 - x / 20 + seed % 30, 255], at); }
      pen.putImageData(dots, 0, 0); return canvas.toDataURL('image/jpeg', .9).split(',')[1];
    }), 'base64');
    assert(photo.length > 1_000_000);
    const field = page.getByLabel('Picture', { exact: true }).filter({ visible: true }), words = page.getByLabel('What does this picture show?', { exact: true }).filter({ visible: true });
    await field.setInputFiles({ name: 'narrow.png', mimeType: 'image/png', buffer: drawnPng(1000, 200, [90, 90, 90]) });
    await page.getByRole('status').filter({ hasText: 'at least 320 pixels' }).waitFor();
    await words.fill('A page of sample records on a laptop'); const count = mutations.length;
    await page.getByRole('button', { name: 'Add picture', exact: true }).click(); await page.getByRole('alert').filter({ hasText: 'at least 320 pixels' }).waitFor();
    assert.equal(mutations.length, count, 'a picture that cannot be used is not sent');
    await field.setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo });
    await page.getByRole('status').filter({ hasText: /^Ready to add: / }).waitFor(); assert.equal(await page.getByText('Check these fields').count(), 0); await page.getByRole('img', { name: 'The picture you chose', exact: true }).waitFor();
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `listing-picture-${width}.png`), fullPage: true }); }
    await page.getByRole('button', { name: 'Add picture', exact: true }).click(); await page.waitForURL('**/listing?notice=picture_added');
    assert.equal(mutations.length, count + 1);
    const sent = Buffer.from(mutations.at(-1).body.image, 'base64');
    assert.equal(mutations.at(-1).body.description, 'A page of sample records on a laptop');
    assert.equal(sent.toString('hex', 0, 2), 'ffd8'); assert(sent.length <= 262_144, `${sent.length} bytes`);
    await page.waitForFunction(() => [...document.querySelectorAll('.picture-list img')].some(image => { image.scrollIntoView(); return image.complete && image.naturalWidth > 0; }));
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `listing-pictures-${width}.png`), fullPage: true }); }
    await page.getByRole('button', { name: 'Remove picture 1', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change', exact: true }).filter({ visible: true }).click();
    await page.waitForURL('**/listing?notice=picture_removed'); assert.equal(mutations.at(-1).method, 'DELETE'); assert.equal(await page.locator('.picture-list li').count(), 0);
    ownPictures.blocked = true;
    try { await page.reload(); await page.getByText(/^AccessLobby took this app’s pictures down/).filter({ visible: true }).waitFor(); assert.equal(await field.count(), 0); }
    finally { ownPictures.blocked = false; }
  });
  await check('a directory page that a person opens is counted once; robots, links and other pages are not', async () => {
    const visit = async (userAgent, steps) => {
      const visitor = await browser.newContext({ serviceWorkers: 'block', ...(userAgent ? { userAgent } : {}) });
      pageViews.length = 0;
      try { await steps(await visitor.newPage()); return pageViews.splice(0); } finally { await visitor.close(); }
    };
    const person = 'Mozilla/5.0 (Linux; Android 14; TECNO KJ5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
    const walk = async tab => {
      for (const path of ['/', '/products', '/help']) await tab.goto(`${origin}${path}`, { waitUntil: 'networkidle' });
      await tab.goto(`${origin}/directory?q=lunch`, { waitUntil: 'networkidle' });
      await tab.getByRole('link', { name: 'Lunch finder', exact: true }).hover(); await tab.waitForLoadState('networkidle');
      await tab.getByRole('link', { name: 'Lunch finder', exact: true }).click(); await tab.getByRole('heading', { name: 'Lunch finder', level: 1, exact: true }).waitFor();
      await tab.waitForLoadState('networkidle');
    };
    assert.deepEqual(await visit(person, walk), ['/v1/public/directory?q=lunch', '/v1/public/applications/lunch-finder']);
    assert.deepEqual(await visit('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', walk), []);
  });
  await check('an organization owner chooses to list it publicly; an administrator can only read the choice', async () => {
    const path = `${origin}/organizations/${organizationId}/listing`;
    await page.goto(`${origin}/organizations/${organizationId}?section=settings`); await page.getByRole('link', { name: 'Public listing', exact: true }).click(); await page.waitForURL(path);
    await page.getByText('Not listed', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await page.getByLabel('Public directory', { exact: true }).inputValue(), 'false');
    await page.getByLabel('Short description', { exact: true }).fill('We keep sample records for sample teams.');
    await page.getByLabel('Public directory', { exact: true }).selectOption('true');
    const count = mutations.length;
    await page.getByRole('button', { name: 'Save', exact: true }).click(); await page.waitForURL('**/listing?notice=listed');
    assert.equal(mutations.length, count + 1);
    assert.deepEqual(mutations.at(-1).body, { description: 'We keep sample records for sample teams.', listed: true, expectedVersion: '0' });
    assert.equal(await page.getByRole('link', { name: 'See the public page', exact: true }).getAttribute('href'), `/directory/organizations/${kitchenId}`);
    await page.getByText('Counting started on 20 November 2026.', { exact: false }).waitFor();
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `organization-listing-${width}.png`), fullPage: true }); }
    try {
      organizationRole = 'administrator'; await page.goto(path); await page.getByText('Only an organization owner can change this.', { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0);
      organizationRole = 'member'; await page.goto(path); await page.getByRole('heading', { name: 'You cannot see this page', exact: true }).waitFor();
    } finally { organizationRole = 'owner'; }
  });
  await check('an app owner accepts the AI text or replaces it, and the label goes', async () => {
    await page.goto(`${origin}/apps/manage/${appId}/listing`); await page.getByText(/^AI will research your app/).filter({ visible: true }).waitFor();
    Object.assign(long, { text: aiText, origin: 'ai', sources: aiSources, version: 1 });
    await page.reload(); await page.getByText('Written by AI', { exact: true }).filter({ visible: true }).waitFor();
    for (const width of [390, 1366]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: resolve(artifacts, `listing-ai-${width}.png`), fullPage: true }); }
    await page.getByRole('button', { name: 'Accept as it is', exact: true }).click();
    await page.waitForURL('**/listing?notice=long_accepted');
    assert.deepEqual(mutations.at(-1).body, { action: 'accept', expectedVersion: '1' });
    assert.equal(await page.getByText('Written by AI', { exact: true }).filter({ visible: true }).count(), 0);
    await page.getByLabel('Long description', { exact: true }).fill('We cook lunch for offices in three cities.\n\nOrder from any phone before noon.');
    await page.getByRole('button', { name: 'Save my text', exact: true }).click();
    await page.waitForURL('**/listing?notice=long_saved');
    assert.deepEqual(mutations.at(-1).body, { action: 'save', text: 'We cook lunch for offices in three cities.\n\nOrder from any phone before noon.', expectedVersion: '2' });
    Object.assign(long, { text: aiText, origin: 'ai', sources: aiSources, version: 4 });
  });
  await check('keyboard menus, 200% text resize, labels and narrow identity', async () => {
    await page.goto(`${origin}/account`); await page.getByText('Sample app 4', { exact: true }).filter({ visible: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    const menu = page.getByRole('navigation', { name: 'Mobile account navigation', exact: true }).locator('.mobile-more');
    const summary = menu.locator('summary'); await summary.focus(); await page.keyboard.press('Enter');
    assert.equal(await menu.getAttribute('open'), '');
    await page.keyboard.press('Tab'); assert(await menu.locator('a').first().evaluate(el => document.activeElement === el));
    await page.keyboard.press('Escape'); assert(await summary.evaluate(el => document.activeElement === el));
    assert.equal(await page.getByRole('main').locator('.identifier-block code').innerText(), personId);
    assert(await page.getByRole('main').locator('.identifier-block code').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const resized = await page.evaluate(async () => {
      document.documentElement.style.fontSize = '200%';
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        viewport: innerWidth, documentWidth: document.documentElement.scrollWidth,
        rootWidth: Math.round(document.documentElement.getBoundingClientRect().width),
        fontSize: getComputedStyle(document.documentElement).fontSize,
        overflowing: Array.from(document.querySelectorAll('body *')).flatMap(element => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1) ? [{
            tag: element.tagName.toLowerCase(), className: typeof element.className === 'string' ? element.className : '',
            left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width),
            scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
          }] : [];
        }).slice(0, 20),
      };
    });
    console.log(`Text resize diagnostic ${JSON.stringify(resized)}`);
    assert.equal(resized.fontSize, '32px', 'The resize check must measure the requested 200% text size');
    assert(resized.documentWidth <= resized.viewport + 1, `text resizing overflows: ${JSON.stringify(resized)}`);
    assert(resized.rootWidth <= resized.viewport + 1, `text resizing expands the page beyond the viewport: ${JSON.stringify(resized)}`);
    await page.screenshot({ path: resolve(artifacts, 'account-text-200.png'), fullPage: true });
    await page.evaluate(() => document.documentElement.style.fontSize = '');
    await page.setViewportSize({ width: 1366, height: 900 });
    // Offscreen skip links are absent from ordinary contrast scans. Measure the
    // actual focused control in system and explicit themes before leaving it.
    for (const [scheme, choice] of [['light', 'system'], ['dark', 'system'], ['light', 'dark'], ['dark', 'light']]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(value => localStorage.setItem('accesslobby-theme', value), choice);
      await page.goto(`${origin}/account`);
      await page.getByRole('button', { name: `Color theme: ${choice}. Activate to switch theme.`, exact: true }).waitFor();
      const skip = page.getByRole('link', { name: 'Skip to main content', exact: true });
      await skip.focus();
      // focus() can resolve before this document's focused geometry is painted.
      // Observe the real focus/viewport boundary; never infer it from contrast.
      await page.waitForFunction(() => {
        const link = document.querySelector('.skip-link');
        if (!link || document.activeElement !== link) return false;
        const box = link.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.top >= 0 && box.left >= 0 &&
          box.right <= innerWidth && box.bottom <= innerHeight;
      }, undefined, { polling: 'raf', timeout: 5000 });
      const focused = await skip.evaluate(link => {
        const style = getComputedStyle(link), box = link.getBoundingClientRect();
        const luminance = value => {
          const rgb = value.match(/[\d.]+/g).slice(0, 3).map(Number).map(channel => {
            const linear = channel / 255;
            return linear <= .04045 ? linear / 12.92 : ((linear + .055) / 1.055) ** 2.4;
          });
          return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
        };
        const foreground = luminance(style.color), background = luminance(style.backgroundColor);
        return { focused: document.activeElement === link,
          visible: box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
          contrast: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) };
      });
      assert(focused.focused && focused.visible && focused.contrast >= 4.5,
        `Focused skip link is unreadable in ${scheme}/${choice}: ${JSON.stringify(focused)}`);
    }
    await page.evaluate(() => localStorage.setItem('accesslobby-theme', 'system'));
    await page.emulateMedia({ colorScheme: 'light' });
    await openAppManagement(page);
    await checkManagementLabels(page);
  });
  await check('the WordPress plugin’s link opens the request form filled in, at phone and desktop width', async () => {
    const site = 'https://shop.example.test', values = { 'app-name': 'Sample Shop', 'app-client': 'shop-example-test', 'app-platform': 'wordpress',
      'app-callback': `${site}/wp-login.php?action=al_callback`, 'app-logout': `${site}/wp-login.php?action=al_signed_out`,
      'app-backchannel': `${site}/wp-json/accesslobby/v1/backchannel-logout` };
    const query = new URLSearchParams({ platform: 'wordpress', name: values['app-name'], client: values['app-client'],
      callback: values['app-callback'], logout: values['app-logout'], backchannel: values['app-backchannel'] });
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${origin}/apps/manage?${query}#connect`);
      const form = page.getByRole('region', { name: 'Application access', exact: true });
      await form.getByText('Filled in from your WordPress plugin.').waitFor();
      // Scoped to the visible region: a streamed page briefly holds a second, hidden copy.
      for (const [id, value] of Object.entries(values)) assert.equal(await form.locator(`#${id}`).inputValue(), value);
      assert(await form.locator('#app-backchannel').isVisible());
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: resolve(artifacts, `wordpress-request-${width}.png`), fullPage: true });
    }
  });
  if (axeSource) await check('automated WCAG checks on light/dark public and account routes', async () => {
    const results = [];
    // Cards that follow each other never touch.
    const touchingCards = () => page.evaluate(() => [...document.querySelectorAll('.surface-card, .availability-panel')].flatMap(card => {
      const next = card.nextElementSibling, own = card.getBoundingClientRect(), box = next?.getBoundingClientRect();
      return next?.matches('.surface-card, .availability-panel') && own.height && box.height && box.top >= own.bottom - 1 && box.top - own.bottom < 8
        ? [`${card.querySelector('h2, h3')?.textContent} / ${next.querySelector('h2, h3')?.textContent}`] : [];
    }));
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme }); await page.setViewportSize({ width: scheme === 'light' ? 390 : 1366, height: 900 });
      for (const path of ['/', '/business', '/help', '/security', `/organizations/${organizationId}`, `/organizations/${organizationId}?section=settings`, `/organizations/${organizationId}/leavers`, `/organizations/${organizationId}/billing`, '/account', '/apps', '/apps/connected', '/apps/manage', '/apps/manage/tests', `/apps/manage/${appId}/insights`, `/apps/manage/${appId}/connection`, `/apps/manage/${appId}/change`, `/apps/manage/${appId}/keys`, `/apps/manage/${appId}/notices`, `/apps/manage/${appId}/listing`, '/switch', '/accounts', '/contexts', `/organizations/${organizationId}`, `/organizations/${organizationId}/apps`, `/organizations/${organizationId}/apps/${installationId}`, `/organizations/${organizationId}/apps/${installationId}/reviews`, `/organizations/${organizationId}/apps/${installationId}/rules`, `/organizations/${organizationId}/apps/people`, `/organizations/${organizationId}/apps/report`, `/apps/manage/${appId}/companies`, structure, `${structure}/${unitIds[1]}`, `/organizations/${organizationId}?section=email-invitations`, `/organizations/${organizationId}/members/change?change=remove&person=${otherId}`, `/invitations/${invitationId}`, `/organizations/${organizationId}/new-owner`, `/organizations/${organizationId}/staff-import`, `/admin/organizations/${organizationId}/staff-import`, '/identity', '/identity/responsibilities', '/security', '/security/recovery-key', '/recovery', '/recovery/request', '/sign-out', '/help', '/products', '/directory', '/directory/lunch-finder', '/privacy']) {
        if (path === '/apps/manage') await openAppManagement(page);
        else {
          await page.goto(origin + path);
          await page.waitForFunction(() => !document.querySelector('.skeleton'));
        }
        results.push({ scheme, path, violations: await scanAccessibility(), touching: await touchingCards() });
      }
    }
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme }); await page.setViewportSize({ width: scheme === 'light' ? 390 : 1366, height: 900 });
      for (const path of [...listingPaths, ...developerPaths, ...appToolPaths, '/trust', '/legal/privacy', '/legal/terms']) {
        await page.goto(origin + path);
        results.push({ scheme, path, violations: await scanAccessibility(), touching: await touchingCards() });
      }
    }
    writeFileSync(resolve(artifacts, 'accessibility.json'), JSON.stringify(results, null, 2));
    assert.deepEqual(results.filter(item => item.violations.length || item.touching.length), []);
  });
  await check('an app leaves the organization: an owner cancels, and a person signs in again before accepting an offered app (OWN-005)', async () => {
    const shots = async name => { for (const [width, scheme] of [[320, 'light'], [1366, 'dark']]) {
      await page.emulateMedia({ colorScheme: scheme }); await page.setViewportSize({ width, height: 900 }); await page.reload();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} overflows at ${width}`);
      if (axeSource) assert.deepEqual(await scanAccessibility(), [], `${name} at ${width}`);
      await page.screenshot({ path: resolve(artifacts, `app-move-${name}-${width}.png`), fullPage: true });
    } };
    const heading = name => page.getByRole('heading', { name, exact: true }).filter({ visible: true }).waitFor();
    try {
      leavingMove = appMove(moveId, { kind: 'organization', organizationId: moveTo, name: 'Receiving company' }, ['cancel']);
      offeredMove = appMove(offerMoveId, { kind: 'person', personId, name: 'Ama Mensah' }, ['accept', 'decline']);
      await page.goto(`${origin}/organizations/${organizationId}`); await heading('Apps moving'); await heading('Leaving this organization'); await shots('organization');
      await page.getByRole('button', { name: 'Cancel the move', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
      await page.getByText('Move cancelled. The app stays with the company.').filter({ visible: true }).waitFor();
      assert.deepEqual(mutations.at(-1), { path: `/v1/application-moves/${moveId}/decision`, method: 'POST', body: { decision: 'cancel' } });
      moveRecent = false; await page.goto(`${origin}/apps/manage`); await heading('Apps offered to you');
      assert.equal(await page.getByRole('button', { name: 'Accept the app', exact: true }).count(), 0, 'accepting waits for a fresh sign-in');
      assert.match(await page.getByRole('link', { name: 'Sign in again', exact: true }).first().getAttribute('href'), /^\/auth\/login\?intent=switch&returnTo=%2Fapps%2Fmanage$/);
      await shots('offered');
      moveRecent = true; await page.goto(`${origin}/apps/manage`);
      await page.getByRole('button', { name: 'Accept the app', exact: true }).click(); await page.getByRole('button', { name: 'Confirm change', exact: true }).click();
      await page.getByText('You accepted.', { exact: false }).filter({ visible: true }).first().waitFor();
      assert.deepEqual(mutations.at(-1), { path: `/v1/application-moves/${offerMoveId}/decision`, method: 'POST', body: { decision: 'accept' } });
      await page.getByText('Waiting time, then the app moves', { exact: false }).filter({ visible: true }).first().waitFor(); await shots('accepted');
    } finally { leavingMove = null; offeredMove = null; moveRecent = false; }
  });

  await check('a person joins two accounts step by step, and an owner can stop it', async () => {
    const shots = async name => { for (const [width, scheme] of [[320, 'light'], [1366, 'dark']]) {
      await page.emulateMedia({ colorScheme: scheme }); await page.setViewportSize({ width, height: 900 }); await page.reload();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} overflows at ${width}`);
      if (axeSource) assert.deepEqual(await scanAccessibility(), [], `${name} at ${width}`);
      await page.screenshot({ path: resolve(artifacts, `account-merge-${name}-${width}.png`), fullPage: true });
    } };
    const press = async (name, confirm) => { await page.getByRole('button', { name, exact: true }).click(); if (confirm) await page.getByRole('button', { name: 'Confirm change', exact: true }).click(); };
    const card = name => page.getByRole('heading', { name, exact: true }).filter({ visible: true }).waitFor();
    const holdsCode = async person => context.addCookies([{ name: 'al-merge', value: await new EncryptJWT({ kind: 'code', personId: person, code: mergeCode }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key),
      url: origin, httpOnly: true, sameSite: 'Lax' }]);
    try {
      companyLinked = false; mergeOpen = false; await page.goto(`${origin}/accounts/merge`); await card('Joining accounts is not open yet'); await shots('closed'); mergeOpen = true;
      mergeRecent = false; await page.goto(`${origin}/accounts/merge`); await card('Step 1: confirm this account'); await page.getByRole('link', { name: 'Sign in again', exact: true }).waitFor(); mergeRecent = true;
      await page.goto(`${origin}/identity`); await page.getByRole('link', { name: 'Join two accounts', exact: true }).click(); await card('Step 1: confirm this account'); await shots('start');
      await press('Start'); await card('Step 2: sign in to your other account'); await shots('other');
      assert.deepEqual(mutations.at(-1), { path: '/v1/account/merge/start', method: 'POST', body: { companySignIn: false } });
      assert.doesNotMatch(page.url() + await page.content(), new RegExp(mergeCode));
      merge = null; await holdsCode(otherId); await page.goto(`${origin}/accounts/merge`); await card('Step 2: confirm this account'); await shots('confirm-account');
      await press('Yes, this is my other account'); await card('Step 3: choose the account that stays');
      assert.deepEqual(mutations.at(-1), { path: '/v1/account/merge/join', method: 'POST', body: { code: mergeCode, companySignIn: false } });
      await page.locator('input[name="close"][value="this"]').check(); await press('Continue'); await page.getByRole('link', { name: 'Stop it first', exact: true }).waitFor(); await shots('service');
      await page.locator('input[name="close"][value="other"]').check(); await press('Show again'); await page.waitForURL('**close=other'); await card('Step 4: check and confirm');
      for (const app of ['Notes', 'Stock room for every branch']) await page.getByText(`Download your ${app} files first.`).filter({ visible: true }).waitFor();
      await shots('choose');
      for (const box of await page.locator('input[name="app"]').all()) await box.check();
      await press('Join these accounts'); await card('Your accounts will be joined'); await page.getByRole('heading', { name: 'Download your files', exact: true }).waitFor(); await shots('waiting');
      assert.deepEqual(mutations.at(-1), { path: '/v1/account/merge/confirm', method: 'POST', body: { mergeId, close: 'other', acceptedApps: ['notes', 'stock-room'] } });
      await page.goto(`${origin}/account`); await page.getByRole('link', { name: 'See the details', exact: true }).filter({ visible: true }).click(); await card('Your accounts will be joined');
      await press('Stop', true); await page.waitForURL('**/accounts/merge?notice=stopped'); await card('Last time');
      merge = mergeView('merged'); await page.goto(`${origin}/accounts/merge`); await card('Your accounts are joined'); await shots('joined');
      await press('Undo', true); await page.waitForURL('**/accounts/merge?notice=undone'); await shots('undone');
      await context.addCookies([{ name: 'al-merge', value: await new EncryptJWT({ kind: 'closed', accessToken: 'closed-account', mergeId, mergedAt: '2026-12-20T10:00:00.000Z', undoUntil: mergeLater, otherEmail: 'k•••@example.test' })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('10m').encrypt(key), url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await page.goto(`${origin}/accounts/merge/closed`); await card('This account was joined with another one'); await shots('closed-account');
      ownerMerges = [{ id: mergeId, closingPersonId: otherId, stayingPersonId: '44444444-4444-4444-8444-444444444445', endsAt: mergeLater, role: 'owner', stayingRole: 'member', higherRole: 'needs_owner' }];
      await page.goto(`${origin}/organizations/${organizationId}`); await card('A member is joining two accounts');
      await page.locator('#account-merges').scrollIntoViewIfNeeded(); await shots('owner');
      await press('Agree to owner', true); await page.waitForURL('**accountMerge=role_agreed#account-merges'); await page.getByText('An owner agreed').waitFor();
      await press('Stop it', true); await page.waitForURL('**accountMerge=stopped#account-merges');
      assert.deepEqual(mutations.at(-1).body, { action: 'stop' }); assert.equal(await page.locator('#account-merges').count(), 0);
      mutations.length = 0;
    } finally { merge = null; ownerMerges = []; mergeOpen = true; mergeRecent = true; await context.clearCookies({ name: 'al-merge' }); await page.emulateMedia({ colorScheme: null }); await page.setViewportSize({ width: 1366, height: 900 }); }
  });
  await check('service failure can retry without re-entering authentication', async () => {
    unavailable = true; await page.goto(`${origin}/account`); await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
    unavailable = false; await page.getByRole('button', { name: 'Try again', exact: true }).click(); await page.getByRole('heading', { name: "You're signed in", exact: true }).waitFor();
  });
  await check('both logout choices preserve current-app and shared-browser scope', async () => {
    const markers = () => mutations.filter(item => item.path === '/v1/session/end').length;
    const before = markers();
    await page.goto(`${origin}/sign-out`); await page.getByRole('button', { name: 'Sign out of this app', exact: true }).click(); await page.waitForURL(origin + '/');
    assert(!(await context.cookies()).some(cookie => cookie.name === 'al-session' || cookie.name === 'al-context'));
    assert.equal(markers(), before);
    await session(); await page.goto(`${origin}/sign-out`); await page.getByRole('button', { name: 'Sign out of AccessLobby and supported apps', exact: true }).click();
    await page.waitForURL('**/iam/logout?**'); assert.equal(new URL(page.url()).searchParams.get('post_logout_redirect_uri'), origin);
    assert(!(await context.cookies()).some(cookie => cookie.name === 'al-session'));
    assert.equal(markers(), before + 1); assert.equal(mutations.at(-1).body, null);
  });
  await check('native POST survives disabled client scripts; no-script loading is explained; cross-origin writes stay rejected', async () => {
    const native = await browser.newContext({ serviceWorkers: 'block' });
    try {
      await native.addCookies([{ name: 'al-session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      const noJs = await native.newPage(); noJs.setDefaultTimeout(8000);
      await noJs.goto(`${origin}/apps/manage`);
      await noJs.getByRole('link', { name: 'Choose who can enter', exact: true }).click();
      await noJs.waitForURL(`**/apps/manage/${appId}/grants`);
      await noJs.locator('#entry-person').fill(otherId);
      const protocol = await native.newCDPSession(noJs);
      await noJs.getByRole('button', { name: 'Grant or renew entry', exact: true }).scrollIntoViewIfNeeded();
      const button = await noJs.getByRole('button', { name: 'Grant or renew entry', exact: true }).boundingBox();
      await protocol.send('Emulation.setScriptExecutionDisabled', { value: true });
      const count = mutations.length;
      await noJs.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
      await noJs.waitForURL(`**/apps/manage/${appId}/grants?notice=granted`, { waitUntil: 'commit' });
      assert.equal(mutations.length, count + 1); assert.equal(mutations.at(-1).method, 'POST');
      assert.deepEqual(mutations.at(-1).body, { personId: otherId });
      assert.match(await noJs.content(), /Some account pages need JavaScript to finish loading/);
      const refused = await native.request.post(`${origin}/apps/action`, { headers: { origin: 'https://untrusted.example' }, form: { intent: 'grant', applicationId: appId, personId: otherId, grantView: 'detail' } });
      assert.equal(refused.status(), 403); assert.equal(mutations.length, count + 1);
    } finally { await native.close(); }
  });
  await check('a form sent during an outage says nothing was changed, and Back returns to it', async () => {
    const own = await browser.newContext({ serviceWorkers: 'block' });
    try {
      await own.addCookies([{ name: 'al-session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      const form = await own.newPage(); form.setDefaultTimeout(8000);
      const target = `${origin}/contexts`, count = mutations.length;
      const field = form.locator('#organization-name').filter({ visible: true });
      await form.goto(target);
      await form.locator('details', { has: form.locator('#organization-name') }).evaluateAll(nodes => nodes.forEach(node => { node.open = true; }));
      await field.fill('Example shop');
      unavailable = true;
      await form.getByRole('button', { name: 'Create organization', exact: true }).click();
      await form.getByRole('heading', { name: 'We could not save that', exact: true }).waitFor();
      assert.equal(mutations.length, count);
      // The page's stylesheet must load under the site's content security policy.
      assert.equal(await form.locator('main').evaluate(node => getComputedStyle(node).boxSizing), 'border-box');
      await form.setViewportSize({ width: 320, height: 640 });
      assert.equal(await form.evaluate(() => document.documentElement.scrollWidth), 320);
      await form.screenshot({ path: resolve(artifacts, 'form-not-saved-320.png') });
      unavailable = false; await form.goBack(); await field.waitFor();
    } finally { unavailable = false; await own.close(); }
  });
  await check('UPD-001: an update keeps the page, the sign-in and what was typed; passwords and one-time keys hold it', async () => {
    const own = await browser.newContext({ serviceWorkers: 'allow' });
    try {
      // Typing is only ever kept for a known person, so this session carries a name and an email address.
      const sealed = await new EncryptJWT({ accessToken: namedToken }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuedAt().setExpirationTime('1h').encrypt(key);
      await own.addCookies([{ name: 'al-session', value: sealed, url: origin, httpOnly: true, sameSite: 'Lax' }]);
      const typing = await own.newPage(), importing = await own.newPage();
      for (const open of [typing, importing]) open.setDefaultTimeout(8000);
      await openAppManagement(typing);
      await importing.goto(`${origin}/organizations/${organizationId}/staff-import`);
      await typing.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
      await importing.getByRole('button', { name: 'Create a key', exact: true }).click();
      await importing.getByText('Your new key', { exact: true }).waitFor();
      const created = mutations.length;
      const stopped = once(server, 'exit', { signal: AbortSignal.timeout(15000) }).catch(() => assert.fail('The website did not stop within 15 seconds of the stop signal'));
      server.kill('SIGTERM'); await stopped; server = startServer('b'.repeat(40));
      for (let i = 0; i < 100; i++) { try { if ((await fetch(`${origin}/manifest.webmanifest`)).ok) break; } catch { /* starting */ } await new Promise(done => setTimeout(done, 100)); }
      await typing.evaluate(async () => { window.earlierDocument = true; await (await navigator.serviceWorker.getRegistration()).update(); });
      await typing.locator('#app-name').fill('Half-finished app'); await typing.locator('#app-description').fill('Typed before the update.');
      await importing.evaluate(() => { window.earlierDocument = true; });
      await importing.getByRole('button', { name: 'Update now', exact: true }).click();
      await importing.getByText('Something on this page is not saved.', { exact: false }).waitFor();
      assert(await importing.evaluate(() => window.earlierDocument), 'A key that is shown once stays on the page');
      await typing.setViewportSize({ width: 390, height: 844 });
      await typing.getByRole('button', { name: 'Update now', exact: true }).waitFor();
      await typing.screenshot({ path: resolve(artifacts, 'update-ready-390.png') });
      // Narrow, with doubled text: the box stays inside the window, and its buttons stay large enough.
      await typing.setViewportSize({ width: 320, height: 800 });
      await typing.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      const parts = await typing.locator('.pwa-update, .pwa-update button').evaluateAll(items => items.map(item => { const box = item.getBoundingClientRect(); return { left: box.left, right: box.right, width: box.width, height: box.height }; }));
      assert(parts.length === 3 && parts.every(box => box.left >= 0 && box.right <= 320 && box.width >= 24 && box.height >= 24), JSON.stringify(parts));
      await typing.evaluate(() => { document.documentElement.style.fontSize = ''; });
      await typing.setViewportSize({ width: 1366, height: 900 });
      await typing.screenshot({ path: resolve(artifacts, 'update-ready-1366.png') });
      await typing.getByRole('button', { name: 'Update now', exact: true }).focus(); await typing.keyboard.press('Enter');
      await typing.waitForFunction(() => !window.earlierDocument);
      await typing.getByText('AccessLobby was updated. What you typed is back and is not saved yet: check it, then send it.', { exact: true }).filter({ visible: true }).waitFor();
      assert.equal(new URL(typing.url()).pathname, '/apps/manage');
      assert.equal(await typing.locator('#app-name').filter({ visible: true }).inputValue(), 'Half-finished app');
      assert.equal(await typing.locator('#app-description').filter({ visible: true }).inputValue(), 'Typed before the update.');
      assert.equal(await typing.evaluate(() => sessionStorage.getItem('accesslobby-kept-form')), null, 'What was kept is removed once it is used');
      assert.equal(await typing.getByRole('button', { name: 'Update now', exact: true }).count(), 0);
      await typing.screenshot({ path: resolve(artifacts, 'update-typing-back-1366.png') });
      assert.equal(mutations.length, created, 'Nothing was sent by the update');
    } finally { await own.close(); }
  });
  await check('no hydration errors; missing-page navigation works', async () => {
    await page.goto(`${origin}/not-a-real-page`); await page.getByRole('heading', { name: 'Let’s find your way back.', exact: true }).waitFor();
    assert.deepEqual(consoleErrors, []);
  });
} finally {
  if (browser) await browser.close(); server.kill('SIGTERM'); api.close();
  writeFileSync(resolve(artifacts, 'report.json'), JSON.stringify({ fixture: 'Loopback-only synthetic identity API; not live IAM acceptance', failures, consoleErrors, pageWeights }, null, 2));
}
if (failures.length) throw new Error(`${failures.length} UI checks failed`);
console.log('Production UI browser smoke passed. Screenshots and report: artifacts/ui-refinement');
