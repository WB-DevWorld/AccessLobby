import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Pool } from 'pg';
import { limitToOrganization } from '../src/company-scope.js';
import { migrationFiles } from '../src/migration-files.js';
import { testRuntimeRole } from './isolated-database.js';
import { companyAccessFixture } from './company-access-fixture.js';

/**
 * SEC-010. Every route about one company, its apps and its services, called for
 * company B by people, apps and services that do not belong to it, over HTTP and
 * with requests that work for B itself. The routes come from route-table.txt, so
 * a new one fails here until it has a request in `bodies` below.
 */
const secret = 'Kestrel'; // In every text of company B, and nowhere else.
const day = 86_400_000;
type Ids = Record<string, string>;
type Company = { ids: Ids; owner: string; member: string; key: string };
type Route = { method: string; path: string };

const table = readFileSync(new URL('./route-table.txt', import.meta.url), 'utf8').trim().split('\n').map(line => line.split(' '));
const calledBy = (...callers: string[]): Route[] => table.filter(([, , caller]) => callers.includes(caller!)).map(([method, path]) => ({ method: method!, path: path! }));
const routes = calledBy('accesslobby-web'), operatorRoutes = calledBy('operator'), machineRoutes = calledBy('machine', 'machine-or-pass');
const companyRoutes = routes.filter(({ path }) => /:(organizationId|installationId|invitationId|transferId)/.test(path));
/** Reads of things a company owns that carry no company in their address. */
const ownedReads = [...routes, ...calledBy('any-client')].filter(({ method, path }) => method === 'GET' && /:(applicationId|identityId)/.test(path) && !path.includes('sharing-permissions'));
/** Changes to an app, a group of apps, a service or an AI agent. */
const ownedWrites = routes.filter(route => route.method !== 'GET' && /:(applicationId|identityId)|application-groups\/:groupId/.test(route.path) && !route.path.includes('sharing-permissions') && !companyRoutes.includes(route));
const queries: Record<string, string> = { 'v1/organizations/:organizationId/member-changes': '?change=remove&person=:personId',
  'v1/organizations/:organizationId/units/:unitId/people': '?list=members', 'v1/organizations/:organizationId/member-names': '?ids=:personId' };

/** A complete request for each write, with the record's own ids. `null`: the route takes no body. */
const bodies: Record<string, ((ids: Ids) => unknown) | null> = {
  'PATCH v1/organizations/:organizationId/members/:personId': () => ({ role: 'administrator' }),
  'DELETE v1/organizations/:organizationId/members/:personId': null,
  'PATCH v1/organizations/:organizationId/profile': () => ({ organizationType: null, businessCategory: null }),
  'POST v1/organizations/:organizationId/owner-request': () => ({ contact: 'billing' }),
  'POST v1/organizations/:organizationId/owner-request/actions': ids => ({ action: 'object', requestId: ids.ownerRequestId }),
  'POST v1/organizations/:organizationId/leaving': () => ({ announce: true }),
  'PATCH v1/organizations/:organizationId/units/:unitId': ids => ({ name: 'Renamed', parentId: null, expectedRevision: ids.unitRevision }),
  'POST v1/organizations/:organizationId/units': () => ({ kind: 'team', name: 'Added', parentId: null }),
  'POST v1/organizations/:organizationId/units/:unitId/close': ids => ({ expectedRevision: ids.unitRevision }),
  'POST v1/organizations/:organizationId/units/:unitId/people': ids => ({ change: 'remove', personIds: [ids.personId] }),
  'POST v1/organizations/:organizationId/units/:unitId/app-rules': ids => ({ installationId: ids.installationId, capabilities: ['sales.read'], days: 30 }),
  'POST v1/organizations/:organizationId/units/:unitId/app-rules/:ruleId/renew': null,
  'POST v1/organizations/:organizationId/units/:unitId/app-rules/:ruleId/retire': null,
  'PUT v1/organizations/:organizationId/contacts/:kind': ids => ({ contact: { name: 'New', email: 'new@example.test' }, expected: { name: ids.contactName, email: ids.contactEmail } }),
  'PUT v1/organizations/:organizationId/member-list': () => ({ visibleTo: 'managers' }),
  'PUT v1/organizations/:organizationId/my-name': () => ({ name: 'Someone' }),
  'POST v1/organizations/:organizationId/listing': () => ({ description: 'A company that sells tea.', listed: true, expectedVersion: '0' }),
  'POST v1/organizations/:organizationId/invitations': ids => ({ personId: ids.strangerId, role: 'member' }),
  'DELETE v1/organizations/:organizationId/invitations/:invitationId': null,
  'POST v1/organizations/:organizationId/email-invitations': () => ({ email: 'more@example.test', role: 'member' }),
  'POST v1/organizations/:organizationId/email-invitations/batch': () => ({ emails: ['some@example.test'], role: 'member' }),
  'DELETE v1/organizations/:organizationId/email-invitations/:invitationId': null,
  'POST v1/organizations/:organizationId/member-changes': ids => ({ change: 'remove', people: [{ personId: ids.personId, expectedRole: 'member' }] }),
  'POST v1/organizations/:organizationId/members/:personId/job': () => ({ job: 'Cashier' }),
  'POST v1/organizations/:organizationId/members/:personId/participation': ids => ({ kind: 'guest', sponsorPersonId: ids.ownerId, endsAt: new Date(Date.now() + 9 * day).toISOString() }),
  'POST v1/organizations/:organizationId/staff-import/keys': () => ({}),
  'DELETE v1/organizations/:organizationId/staff-import/keys/:keyId': null,
  'POST v1/organizations/:organizationId/staff-import/people/:staffId/invite': null,
  'POST v1/organizations/:organizationId/company-checks': () => ({ legalName: 'A company', website: 'example.test', privacyNoticeUrl: 'https://example.test/privacy', privacyContact: 'privacy@example.test', acceptedTerms: '2026-12-draft-1' }),
  'POST v1/organizations/:organizationId/sharing-decisions': ids => ({ applicationId: ids.applicationId, purposeCode: 'support', requestId: randomUUID(), wordingHash: 'a'.repeat(64), choice: 'refused' }),
  'POST v1/organizations/:organizationId/sharing-stops/confirmation': ids => ({ stops: [{ applicationId: ids.applicationId, purposeCode: 'support', version: 1, organizationAnswer: 0, stay: null, subject: `alx_${'a'.repeat(43)}` }] }),
  'POST v1/organizations/:organizationId/account-merges/:mergeId': () => ({ action: 'stop' }),
  'POST v1/invitations/:invitationId/respond': () => ({ decision: 'decline' }),
  'POST v1/invitations/:invitationId/report': () => ({ reason: 'unknown_sender' }),
  'POST v1/application-transfers/:transferId/decision': () => ({ decision: 'accept' }),
  'POST v1/organization-installations/:installationId/groups': ids => ({ label: 'Added', expectedInstallationRevision: ids.installationRevision }),
  'POST v1/organization-installations/:installationId/groups/:groupId/membership': ids => ({ termId: ids.termId, expectedGroupRevision: ids.groupRevision, operation: 'remove' }),
  'POST v1/organization-installations/:installationId/assignments': ids => ({ termId: ids.termId, capability: 'sales.read', expectedAuthorityRevision: ids.authorityRevision,
    expiresAt: new Date(Date.now() + 9 * day).toISOString(), source: { kind: 'direct' } }),
  'POST v1/organization-installations/:installationId/assignments/:assignmentId/end': ids => ({ expectedAuthorityRevision: ids.authorityRevision }),
  'POST v1/organization-installations/:installationId/access-requests': () => ({ capability: 'studio.publish', reason: 'For work', days: 30 }),
  'POST v1/organization-installations/:installationId/access-requests/:requestId/cancel': null,
  'POST v1/organization-installations/:installationId/access-requests/:requestId/decision': () => ({ decision: 'approve' }),
  'POST v1/organization-installations/:installationId/access-review-schedule': () => ({ title: 'Regular', everyDays: 90, dueInDays: 14, onMissed: 'keep' }),
  'POST v1/organization-installations/:installationId/access-review-schedule/end': null,
  'POST v1/organization-installations/:installationId/access-reviews': () => ({ title: 'Another', dueInDays: 14, onMissed: 'keep' }),
  'POST v1/organization-installations/:installationId/access-reviews/:reviewId/items/:assignmentId/decision': () => ({ decision: 'end' }),
  'POST v1/organization-installations/:installationId/access-reviews/:reviewId/close': null,
  'POST v1/organization-installations/:installationId/job-rules': ids => ({ job: 'Driver', groupId: ids.groupId, capabilities: ['sales.read'], days: 30 }),
  'POST v1/organization-installations/:installationId/job-rules/:ruleId/renew': null,
  'POST v1/organization-installations/:installationId/job-rules/:ruleId/retire': null,
  'POST v1/organization-installations/:installationId/delegations': ids => ({ delegatePersonId: ids.personId, capability: 'studio.write', endsAt: new Date(Date.now() + 5 * day).toISOString() }),
  'POST v1/organization-installations/:installationId/delegations/:delegationId/end': null,
  'POST v1/organization-installations/:installationId/confirmation': ids => ({ decision: 'accept', expectedRevision: ids.installationRevision, workspaceBindingRef: 'workspace/x' }),
  'POST v1/organization-installations/:installationId/end': ids => ({ expectedRevision: ids.installationRevision }),
  'PATCH v1/applications/:applicationId': ids => ({ expectedConfigurationHash: ids.configurationHash, reference: 'ticket:9', name: 'Renamed', platform: 'web', redirectUri: ids.redirectUri,
    logoutUri: ids.logoutUri, visibility: 'hidden', admission: 'grant_required' }),
  'DELETE v1/applications/:applicationId/grants/:personId': null,
  'DELETE v1/applications/:applicationId/pictures/:pictureId': null,
  'POST v1/application-groups/:groupId': () => ({ name: 'Renamed' }),
  'POST v1/application-tests/:applicationId/end': null,
  'POST v1/applications/:applicationId/authority-notices': () => ({ url: 'https://notices.example.com/accesslobby' }),
  'POST v1/applications/:applicationId/cancel': ids => ({ expectedConfigurationHash: ids.configurationHash, reference: 'ticket:9' }),
  'POST v1/applications/:applicationId/change': ids => ({ redirectUri: ids.redirectUri, logoutUri: ids.logoutUri, backchannelLogoutUri: null, admission: 'authenticated_open',
    note: 'Everyone may come in now.', expectedConfigurationHash: ids.configurationHash }),
  'POST v1/applications/:applicationId/change/:changeId/proof': () => ({ expectedRevision: 1 }),
  'POST v1/applications/:applicationId/change/:changeId/switch': () => ({ expectedRevision: 1 }),
  'POST v1/applications/:applicationId/change/:changeId/withdraw': () => ({ expectedRevision: 1 }),
  'POST v1/applications/:applicationId/entry-requests/:personId/decline': null,
  'POST v1/applications/:applicationId/favourite': () => ({ favourite: true }),
  'POST v1/applications/:applicationId/grants': ids => ({ personId: ids.ownerId }),
  'POST v1/applications/:applicationId/group': ids => ({ environment: 'test', groupId: ids.appGroupId }),
  'POST v1/applications/:applicationId/installations': ids => ({ customerOrganizationId: ids.organizationId }),
  'POST v1/applications/:applicationId/key-requirement': () => ({ expectedRevision: 1, required: true }),
  'POST v1/applications/:applicationId/keys': () => ({ expectedRevision: 1, publicKey: publicKeyText() }),
  'POST v1/applications/:applicationId/keys/:keyId/remove': () => ({ expectedRevision: 1 }),
  'POST v1/applications/:applicationId/listing': () => ({ description: 'An app that sells tea.', listed: false, expectedVersion: '0' }),
  'POST v1/applications/:applicationId/long-description': () => ({ action: 'save', text: 'This app sells tea to people who like tea. '.repeat(6).trim(), expectedVersion: '0' }),
  'POST v1/applications/:applicationId/machine-access/:permissionId/answer': () => ({ answer: 'refused' }),
  'POST v1/applications/:applicationId/pictures': () => ({ image: picture(2), description: 'The first page of the app' }),
  'POST v1/applications/:applicationId/resubmit': ids => ({ expectedConfigurationHash: ids.configurationHash, reference: 'ticket:9' }),
  'POST v1/applications/:applicationId/sharing-requests': () => ({ purposeCode: 'support', purpose: 'To answer your questions.', name: 'optional', email: 'none', work: 'none', neededReason: null }),
  'POST v1/applications/:applicationId/signup': () => ({ open: true, expectedVersion: '1' }),
  'POST v1/applications/:applicationId/support': () => ({ contact: 'mailto:help@example.com', expectedVersion: 0 }),
  'POST v1/applications/:applicationId/transfer': ids => ({ organizationId: ids.organizationId }),
  'POST v1/applications/:applicationId/transfer/cancel': null,
  'POST v1/applications/:applicationId/move': ids => ({ personId: ids.personId }),
  'POST v1/application-moves/:moveId/decision': () => ({ decision: 'cancel' }),
  'POST v1/applications/:applicationId/verify-origin': null,
  'POST v1/machine-identities/:identityId/app-requests': ids => ({ clientId: ids.studioClientId, access: 'read' }),
  'POST v1/machine-identities/:identityId/app-requests/:permissionId/end': () => ({ confirm: true }),
  'POST v1/machine-identities/:identityId/key': () => ({ publicKey: JSON.parse(publicKeyText()), expectedVersion: 1 }),
  'POST v1/machine-identities/:identityId/responsible-person': () => ({ expectedVersion: 1 }),
  'POST v1/machine-identities/:identityId/stop': () => ({ confirm: true }),
};
const publicKeyText = () => JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }));
/** A PNG of a sensible size; `seed` makes it another one. */
function picture(seed: number): string {
  const number = (value: number) => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };
  const chunk = (name: string, content: Buffer) => Buffer.concat([number(content.length), Buffer.from(name), content, Buffer.alloc(4)]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.concat([number(640), number(400), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', Buffer.alloc(40, seed)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

async function onlyOwnRows(pool: Pool, first: string, second: string) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const walled = (await db.query<{ name: string }>(`SELECT c.relname AS name FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
      WHERE c.relnamespace=current_schema()::regnamespace AND p.polname='one_organization_at_a_time' ORDER BY 1`)).rows.map(row => row.name);
    const rows = async (table: string) => (await db.query<{ row: string }>(`SELECT t::text AS row FROM ${table} t`)).rows.map(item => item.row);
    const all = new Map<string, string[]>(), own: Map<string, string[]>[] = [new Map(), new Map()];
    for (const table of walled) all.set(table, await rows(table));
    for (const [index, organization] of [first, second].entries()) {
      await limitToOrganization(db, organization);
      for (const table of walled) own[index]!.set(table, await rows(table));
    }
    // Not filled by this fixture; the rule is the same loop in the same migration.
    const empty = ['organization_departure_apps', 'organization_departures', 'organization_invoices', 'organization_membership_terms', 'organization_plans', 'organization_rule_renewals'];
    for (const table of walled) {
      const [mine, theirs] = own.map(found => found.get(table)!) as [string[], string[]];
      assert.equal(mine.filter(row => theirs.includes(row)).length, 0, `${table}: a row is shown to both companies`);
      if (empty.includes(table)) continue;
      assert(mine.length && theirs.length, `${table}: each company sees its own rows`);
      assert(all.get(table)!.length >= mine.length + theirs.length, table);
    }
    await db.query('ROLLBACK');
  } finally { db.release(); }
}

test('SEC-010 over HTTP: nobody outside a company reads or changes anything of it, on any route', async () => {
  const f = await companyAccessFixture();
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' };
  let issuer = '';
  const iam = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/certs' ? { keys: [jwk] } : { issuer, jwks_uri: `${issuer}/certs` }));
  });
  iam.listen(0, '127.0.0.1'); await once(iam, 'listening');
  issuer = `http://127.0.0.1:${(iam.address() as AddressInfo).port}`;
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = (probe.address() as AddressInfo).port; probe.close(); await once(probe, 'close');
  const schema = (await f.pool.query<{ schema: string }>('SELECT current_schema() AS schema')).rows[0]!.schema;
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set('options', `-c search_path=${schema}${testRuntimeRole ? ` -c role=${testRuntimeRole}` : ''}`);
  const base = `http://127.0.0.1:${port}`;
  const budgets = Object.fromEntries(['AUTH_RESOLUTION', 'CAPABILITY', 'PRIVATE_READ', 'EXPENSIVE_EXPORT', 'INVITATION_WRITE', 'APP_REGISTRATION_WRITE']
    .flatMap(name => [[`REQUEST_BUDGET_${name}_CAPACITY`, '9000'], [`REQUEST_BUDGET_${name}_REFILL_PER_MINUTE`, '9000']]));
  const api = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, ...budgets, DATABASE_URL: url.href, OIDC_ISSUER: issuer, OIDC_API_AUDIENCE: 'fixture-api', ALLOWED_CLIENT_IDS: 'accesslobby-web', PORT: String(port),
      STAFF_IMPORT_ENABLED: 'true', API_PUBLIC_ORIGIN: base, BILLING_ENABLED: 'true', OUTSIDE_APPS_ENABLED: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const stream of [api.stdout, api.stderr]) stream.on('data', chunk => { log += chunk; });
  const tokens = new Map<string, string>();
  const signedIn = async (person: string, client = 'accesslobby-web') => {
    const name = `${person} ${client}`;
    if (!tokens.has(name)) {
      const now = Math.floor(Date.now() / 1000);
      tokens.set(name, await new SignJWT({ azp: client, sid: randomUUID(), auth_time: now, typ: 'Bearer', acr: '2' }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
        .setIssuer(issuer).setAudience('fixture-api').setSubject(person).setIssuedAt(now).setExpirationTime('1h').sign(privateKey));
    }
    return tokens.get(name)!;
  };
  const machineToken = (identityId: string) => new SignJWT({ azp: `machine-${identityId}` }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
    .setIssuer(issuer).setAudience('accesslobby-machine').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const send = async (bearer: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/${path}`, { method, headers: { ...headers, authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, text: await response.text() };
  };
  const call = async (person: string, method: string, path: string, body?: unknown) => send(await signedIn(person), method, path, body);
  const must = async (person: string, method: string, path: string, body?: unknown) => {
    const answer = await call(person, method, path, body);
    assert(answer.status < 300, `${method} ${path}: ${answer.status} ${answer.text}`);
    return JSON.parse(answer.text);
  };
  const one = async (sql: string, ...values: unknown[]) => (await f.pool.query(sql, values)).rows[0] as Record<string, string>;
  const strangerId = randomUUID(), publisherServiceId = randomUUID();
  const studioClientId = (await one('SELECT client_id FROM applications WHERE id=$1', f.app.id)).client_id!;

  /** The same records in each company; only B's carry the secret. */
  const fill = async (orgId: string, owner: string, installationId: string, word: string): Promise<Company> => {
    const member = randomUUID(), slug = word.toLowerCase(), org = `v1/organizations/${orgId}`, app = `v1/organization-installations/${installationId}`;
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [member]);
    for (const person of [owner, member]) await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2::text,$2::uuid)', [issuer, person]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [orgId, member]);
    await f.pool.query(`INSERT INTO staff_import_settings(organization_id,status,domains,changed_by,reference) VALUES($1,'on',$2,$3,'ticket:1')`, [orgId, [`${slug}.example.test`], owner]);
    await f.pool.query(`INSERT INTO organization_standing_changes(organization_id,version,status,reference,changed_by) VALUES($1,1,'active',$2,$3)`, [orgId, `case:${slug}`, owner]);
    // OWN-007: what the owner was told last about this organization.
    await f.pool.query("INSERT INTO organization_owner_reminders(organization_id,person_id,owners_mark) VALUES($1,$2,'1:60')", [orgId, owner]);
    await must(owner, 'PUT', `${org}/my-name`, { name: `${word} Owner` });
    await must(member, 'PUT', `${org}/my-name`, { name: `${word} Member` });
    await must(owner, 'PUT', `${org}/contacts/billing`, { contact: { name: `${word} Billing`, email: `billing@${slug}.example.test` }, expected: null });
    await must(owner, 'POST', `${org}/units`, { kind: 'team', name: `${word} Team`, parentId: null });
    const unitId = (await one('SELECT id FROM organization_units WHERE organization_id=$1', orgId)).id!;
    await must(owner, 'POST', `${org}/units/${unitId}/people`, { change: 'add', personIds: [member] });
    await must(owner, 'POST', `${org}/units/${unitId}/app-rules`, { installationId, capabilities: ['studio.write'], days: 60 });
    await must(owner, 'POST', `${org}/invitations`, { personId: strangerId, role: 'member' });
    await must(owner, 'POST', `${org}/email-invitations`, { email: `guest@${slug}.example.test`, role: 'member', inviterName: `${word} Owner` });
    await must(owner, 'POST', `${app}/groups`, { label: `${word} Group`, expectedInstallationRevision: (await one('SELECT revision::text FROM organization_installations WHERE id=$1', installationId)).revision });
    const groupId = (await one('SELECT id FROM assignment_groups WHERE installation_id=$1 AND label=$2', installationId, `${word} Group`)).id!;
    const termId = (await one('SELECT id FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2', orgId, member)).id!;
    const ownerTerm = (await one('SELECT id FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2', orgId, owner)).id!;
    await must(owner, 'POST', `${app}/groups/${groupId}/membership`, { termId, expectedGroupRevision: '1', operation: 'add' });
    const revision = async () => (await one("SELECT revision::text FROM authority_streams WHERE scope_kind='installation' AND scope_id=$1", installationId)).revision!;
    for (const term of [termId, ownerTerm]) await must(owner, 'POST', `${app}/assignments`, { termId: term, capability: 'studio.write', expectedAuthorityRevision: await revision(),
      expiresAt: new Date(Date.now() + 20 * day).toISOString(), source: { kind: 'direct' } });
    await must(owner, 'POST', `${app}/job-rules`, { job: `${word} clerk`, groupId, capabilities: ['sales.read'], days: 30 });
    await must(owner, 'POST', `${org}/members/${member}/job`, { job: `${word} clerk` });
    await must(owner, 'POST', `${org}/members/${member}/participation`, { kind: 'supplier', supplierName: `${word} Supplies`, sponsorPersonId: owner, endsAt: new Date(Date.now() + 9 * day).toISOString() });
    await must(member, 'POST', `${app}/access-requests`, { capability: 'studio.publish', reason: `${word} reason`, days: 30 });
    await must(owner, 'POST', `${app}/delegations`, { delegatePersonId: member, capability: 'studio.write', endsAt: new Date(Date.now() + 5 * day).toISOString(), note: `${word} note` });
    await must(owner, 'POST', `${app}/access-reviews`, { title: `${word} review`, dueInDays: 14, onMissed: 'end' });
    await must(owner, 'POST', `${app}/access-review-schedule`, { title: `${word} schedule`, everyDays: 90, dueInDays: 14, onMissed: 'end' });
    const { key } = await must(owner, 'POST', `${org}/staff-import/keys`, {}) as { key: string };
    const staff = await send(key, 'POST', 'scim/v2/Users', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: `staff@${slug}.example.test`, active: true });
    assert.equal(staff.status, 201, staff.text);
    // Expired, so that inviting this person again is a request that works.
    await f.pool.query(`UPDATE organization_email_invitations SET created_at=now()-interval '9 days',expires_at=now()-interval '1 day' WHERE email=$1`, [`staff@${slug}.example.test`]);
    const request = (person: string, name: string, organizationId?: string) => f.apps.request(person, { clientId: `${slug}-${randomUUID().slice(0, 8)}`, name, redirectUri: `https://${slug}.example.test/callback`,
      logoutUri: `https://${slug}.example.test/`, visibility: 'hidden', admission: 'grant_required', ...(organizationId ? { organizationId } : {}) });
    const owned = await request(owner, `${word} App`, orgId), personal = await request(member, `${word} Personal`);
    await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [owned.id]);
    await must(member, 'POST', `v1/applications/${personal.id}/transfer`, { organizationId: orgId });
    // OWN-005: the company's app is on its way to a member.
    const moveId = randomUUID();
    await f.pool.query(`INSERT INTO application_moves(id,application_id,from_organization_id,to_person_id,requested_by,second_owner_needed,status,expires_at)
      VALUES($1,$2,$3,$4,$5,false,'agreeing',now()+interval '7 days')`, [moveId, owned.id, orgId, member, owner]);
    // MRG-001: a member of this company is joining this account with another one.
    const [leaving, staying, mergeId] = [randomUUID(), randomUUID(), randomUUID()];
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [leaving, staying]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [orgId, leaving]);
    await f.pool.query(`INSERT INTO account_merges(id,first_person_id,second_person_id,closing_person_id,status,proof_ends_at,confirmed_at,confirmed_by,wait_ends_at)
      VALUES($1,$2,$3,$2,'waiting',now(),now(),$3,now()+interval '7 days')`, [mergeId, leaving, staying]);
    await f.pool.query("INSERT INTO account_merge_roles(merge_id,organization_id,role,confirmed_by) VALUES($1,$2,'administrator',$3)", [mergeId, orgId, owner]);
    await f.pool.query("INSERT INTO account_merge_moves(merge_id,kind,target_id,organization_id) VALUES($1,'membership',$2,$2)", [mergeId, orgId]);
    const identityId = randomUUID();
    await f.pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,expires_at)
      VALUES($1,'ai_agent',$2,$3,$4,$5,$5,now()+interval '30 days')`, [identityId, `${word} Agent`, `${word} answers questions`, orgId, owner]);
    const clientId = (await one('SELECT client_id FROM applications WHERE id=$1', owned.id)).client_id!, ownApp = `v1/applications/${owned.id}`;
    await must(owner, 'POST', 'v1/application-groups', { applicationId: owned.id, environment: 'live', name: `${word} Apps` });
    await must(owner, 'POST', `${ownApp}/keys`, { expectedRevision: 0, publicKey: publicKeyText() });
    await must(owner, 'POST', `${ownApp}/pictures`, { image: picture(1), description: `${word} first page` });
    await must(owner, 'POST', `${ownApp}/grants`, { personId: member });
    const { application } = await must(owner, 'GET', ownApp) as { application: Record<string, string> };
    await must(owner, 'POST', `${ownApp}/change`, { redirectUri: `https://new.${slug}.example.test/callback`, logoutUri: `https://new.${slug}.example.test/`, backchannelLogoutUri: null,
      admission: 'grant_required', note: `${word} moves house`, expectedConfigurationHash: application.configurationHash });
    // An approved agent and an approved service of the company, both able to sign in.
    const workingId = async (kind: string, requestsApps: boolean) => {
      const machine = randomUUID();
      await f.pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$6,now()+interval '30 days')`, [machine, kind, `${word} working ${kind}`, `${word} does the work`, orgId, owner]);
      await f.pool.query("INSERT INTO machine_identity_applications(machine_identity_id,application_id,access) VALUES($1,$2,'write')", [machine, owned.id]);
      if (requestsApps) await f.pool.query('INSERT INTO machine_app_requesters(machine_identity_id) VALUES($1)', [machine]);
      await f.pool.query("UPDATE machine_identities SET status='approved',decided_by=$2,decided_at=now(),decision_reference='ticket:1',version=version+1 WHERE id=$1", [machine, f.publisherOwner]);
      await f.pool.query("INSERT INTO machine_identity_sign_in(machine_identity_id,public_key,key_id,submitted_by,status,ready_at) VALUES($1,'{}',$2,$3,'ready',now()-interval '1 minute')",
        [machine, randomBytes(32).toString('base64url'), owner]);
      return machine;
    };
    const agentId = await workingId('ai_agent', false), serviceId = await workingId('service', true);
    // The company's agent asks for the publisher's app, and the publisher's service for the company's app.
    const asked = async (machine: string, application: string) => {
      const permission = randomUUID();
      await f.pool.query("INSERT INTO machine_app_permissions(id,machine_identity_id,application_id,requested_access,requested_by) VALUES($1,$2,$3,'read',$4)", [permission, machine, application, owner]);
      return permission;
    };
    const agentRequestId = await asked(identityId, f.app.id), appRequestId = await asked(publisherServiceId, owned.id);
    // A member lets the agent act for them in the company's app, and wants to be asked before each change.
    await f.pool.query('INSERT INTO person_application_connections(person_id,client_id) VALUES($1,$2)', [member, clientId]);
    const personPermissionId = randomUUID();
    await f.pool.query(`INSERT INTO person_agent_permissions(id,person_id,machine_identity_id,application_id,access,expires_at,asks_before_change)
      VALUES($1,$2,$3,$4,'read',now()+interval '7 days',true)`, [personPermissionId, member, agentId, owned.id]);
    // Somebody of the company asked to become its owner. No earlier owner is named, because one who signs in here would end it.
    await f.pool.query(`INSERT INTO organization_owner_requests(id,organization_id,asked_by,status,proof_kind,proof_target,code,earlier_owners,expires_at)
      VALUES(gen_random_uuid(),$1,$2,'proof','contact','billing','ABCDEFGHJK','{}',now()+interval '30 days')`, [orgId, member]);
    const id = async (table: string, extra = '') => (await one(`SELECT id FROM ${table} WHERE organization_id=$1 ${extra} LIMIT 1`, orgId)).id!;
    return { owner, member, key, ids: { organizationId: orgId, mergeId, moveId, installationId, unitId, groupId, termId, personId: member, ownerId: owner, strangerId, kind: 'billing', applicationId: owned.id, identityId,
      clientId, studioClientId, agentId, serviceId, agentRequestId, appRequestId, personPermissionId, configurationHash: application.configurationHash!,
      redirectUri: application.redirectUri!, logoutUri: application.logoutUri!, appGroupId: (await one('SELECT id FROM application_groups WHERE owner_organization_id=$1', orgId)).id!,
      ...Object.fromEntries(await Promise.all([['appKeyId', 'application_keys'], ['pictureId', 'application_pictures'], ['changeId', 'application_change_requests']]
        .map(async ([name, records]) => [name, (await one(`SELECT id FROM ${records} WHERE application_id=$1`, owned.id)).id!]))),
      contactName: `${word} Billing`, contactEmail: `billing@${slug}.example.test`,
      assignmentId: await id('organization_assignments', `AND source_kind='direct' AND term_id='${termId}'`), requestId: await id('organization_access_requests'), ownerRequestId: await id('organization_owner_requests'), reviewId: await id('access_reviews'),
      jobRuleId: await id('organization_job_rules'), unitRuleId: await id('organization_unit_app_rules'), delegationId: await id('organization_delegations'), keyId: await id('staff_import_keys'),
      staffId: await id('staff_import_people'), personInvitationId: await id('organization_invitations'),
      emailInvitationId: await id('organization_email_invitations', "AND email LIKE 'guest@%'"), transferId: (await one('SELECT id FROM application_transfers WHERE to_organization_id=$1', orgId)).id!,
      unitRevision: (await one('SELECT revision::text FROM organization_units WHERE id=$1', unitId)).revision!,
      installationRevision: (await one('SELECT revision::text FROM organization_installations WHERE id=$1', installationId)).revision!,
      groupRevision: (await one('SELECT revision::text FROM assignment_groups WHERE id=$1', groupId)).revision!, authorityRevision: await revision() } };
  };
  /** The value of one parameter: some kinds of record share a name. */
  const value = (path: string, name: string, ids: Ids) => ids[name === 'ruleId' ? path.includes('/units/') ? 'unitRuleId' : 'jobRuleId'
    : name === 'groupId' && path.includes('application-groups') ? 'appGroupId' : name === 'keyId' && path.includes('/applications/') ? 'appKeyId'
    : name === 'permissionId' ? path.includes('/machine-access/') ? 'appRequestId' : 'agentRequestId'
    : name === 'invitationId' ? path.includes('/email-invitations/') ? 'emailInvitationId' : 'personInvitationId' : name] ?? assert.fail(`${path}: no ${name}`);
  const address = (path: string, ids: Ids) => (path + (queries[path] ?? '')).replace(/:(\w+)/g, (_all, name: string) => value(path, name, ids));
  const body = ({ method, path }: Route, ids: Ids) => {
    if (method === 'GET') return undefined;
    const make = bodies[`${method} ${path}`];
    assert(make !== undefined, `Add a request for the new route ${method} ${path} to this test`);
    return make?.(ids);
  };
  /** Everything stored about companies (without the note of when an app last connected, which is saved later), so that a refused request can be shown to have changed nothing. */
  const tables = (await f.pool.query<{ name: string }>(`SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema,table_name)
    WHERE c.table_schema=$1 AND t.table_type='BASE TABLE' AND c.table_name<>'application_connection_signals' AND c.column_name IN ('organization_id','installation_id','owner_organization_id','to_organization_id','review_id','rule_id','application_id',
      'machine_identity_id','permission_id') GROUP BY 1 ORDER BY 1`, [schema])).rows.map(row => row.name);
  const stored = async () => Object.fromEntries(await Promise.all([...tables, 'organizations', 'authority_streams'].map(async name =>
    [name, (await one(`SELECT count(*) || ':' || coalesce(md5(string_agg(t::text,'|' ORDER BY t::text)),'') AS sum FROM ${name} t`)).sum])));

  try {
    for (let attempt = 0; ; attempt++) {
      if (api.exitCode !== null || attempt > 200) assert.fail(`API did not start: ${log.slice(-800)}`);
      try { if ((await fetch(`${base}/health/live`)).ok) break; } catch { /* still starting */ }
      await delay(100);
    }
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [strangerId]);
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2::text,$2::uuid)', [issuer, f.publisherOwner]);
    await f.pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,expires_at)
      VALUES($1,'service','Studio service','Reads the customer list',$2,$3,$3,now()+interval '30 days')`, [publisherServiceId, f.publisher.id, f.publisherOwner]);
    const a = await fill(f.companyA.id, f.aOwner, f.a.id, 'Harbour'), b = await fill(f.companyB.id, f.bOwner, f.b.id, secret);
    // Everything that identifies B's records. The stranger is invited by both companies.
    const known = Object.entries(b.ids).filter(([name, id]) => /^[0-9a-f-]{36}$/.test(id) && name !== 'strangerId').map(([, id]) => id);
    const problems: string[] = [];
    const quiet = (label: string, text: string, sent: string) => {
      if (text.toLowerCase().includes(secret.toLowerCase())) problems.push(`${label} shows a text of the other company`);
      for (const id of known) if (text.includes(id) && !sent.includes(id)) problems.push(`${label} shows a record id of the other company`);
    };
    const refused = async (who: string, person: string, route: Route, ids: Ids) => {
      const path = address(route.path, ids), sent = body(route, ids), answer = await call(person, route.method, path, sent);
      const label = `${who}: ${route.method} ${route.path}`;
      // 403 and 404 are the refusal itself. 400 would mean that the request never reached it.
      if (answer.status !== 403 && answer.status !== 404) problems.push(`${label} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(label, answer.text, path + JSON.stringify(sent ?? ''));
    };
    // The wall itself, table by table: with A or B named, a query without any condition finds only that one's rows.
    if (testRuntimeRole) await onlyOwnRows(f.pool, f.companyA.id, f.companyB.id);
    // One member of each company uses the app that both companies have.
    for (const person of [a.member, b.member]) await f.pool.query(`WITH g AS (INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3))
      INSERT INTO application_members(application_id,person_id) VALUES($1,$2)`, [f.app.id, person, f.publisherOwner]);
    // Every install runs all migrations again, on records like these.
    const installer = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1, options: `-c search_path=${schema}` });
    try { for (const file of migrationFiles) await installer.query(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8')); }
    finally { await installer.end(); }
    const before = await stored();

    // 1. Company B's own addresses, from the owner and a member of A, and from the app's publisher.
    for (const route of [...companyRoutes, ...ownedReads, ...ownedWrites]) {
      await refused("A's owner", a.owner, route, b.ids);
      await refused("A's member", a.member, route, b.ids);
      // The publisher may end an installation and look up a term in it: that is its side of the app.
      if (!/installationId\/(end|members\/:personId\/term)$/.test(route.path)) await refused('the publisher', f.publisherOwner, route, b.ids);
    }
    // 2. A's own address with a record of B inside it, one parameter or field at a time.
    for (const route of [...companyRoutes, ...ownedReads, ...ownedWrites].filter(({ path }) => /:(organizationId|installationId|applicationId|identityId)/.test(path))) {
      const outer = /:(organizationId|installationId|applicationId|identityId)/.exec(route.path)![1]!;
      // Offering an app to another company, and letting its people in, is what these are for.
      if (/applicationId\/(installations|grants|entry-requests\/:personId\/decline)$/.test(route.path) && route.method === 'POST') continue;
      const inner = [...route.path.matchAll(/:(\w+)/g)].map(match => match[1]!).filter(name => name !== outer && name !== 'kind');
      if (route.method === 'GET' && !inner.length) continue;
      const mixed = { ...b.ids, [outer]: a.ids[outer]!, installationRevision: a.ids.installationRevision!, authorityRevision: a.ids.authorityRevision!,
        configurationHash: a.ids.configurationHash! };
      const sent = JSON.stringify(body(route, mixed) ?? '');
      if (!inner.length && !known.some(id => sent.includes(id))) continue;
      const answer = await call(a.owner, route.method, address(route.path, mixed), body(route, mixed)), label = `mixed: ${route.method} ${route.path}`;
      // Names for people who are not in the company are left out of an ordinary answer, and removing a picture that the app does not have changes nothing.
      const nothing = /member-names$/.test(route.path) || /pictures\/:pictureId$/.test(route.path) && answer.text.includes('"changed":false');
      if (answer.status < 400 && !nothing || answer.status === 400 || answer.status >= 500) problems.push(`${label} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(label, answer.text, address(route.path, mixed) + sent);
    }
    // 3. A's own pages and lists never contain anything of B.
    for (const route of routes.filter(({ method, path }) => method === 'GET' && !/:(clientId|agentId|publicId|pictureId|purposeCode|handle|invitationId)/.test(path))) {
      const path = address(route.path, a.ids), answer = await call(a.owner, 'GET', path);
      if (answer.status >= 500) problems.push(`own page ${route.path} answered ${answer.status}`);
      if (companyRoutes.includes(route) && answer.status !== 200) problems.push(`own page ${route.path} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(`own page ${route.path}`, answer.text, '');
    }
    // 4. A's staff import key with a person of B.
    for (const [method, sent] of [['GET'], ['PUT', { userName: 'x@harbour.example.test', active: false }],
      ['PATCH', { Operations: [{ op: 'replace', path: 'active', value: false }] }], ['DELETE']] as [string, unknown?][]) {
      const answer = await send(a.key, method, `scim/v2/Users/${b.ids.staffId}`, sent);
      if (answer.status !== 404) problems.push(`staff import ${method} answered ${answer.status}`);
      quiet(`staff import ${method}`, answer.text, b.ids.staffId!);
    }
    const everyone = await send(a.key, 'GET', 'scim/v2/Users');
    assert.equal(everyone.status, 200); quiet('staff import list', everyone.text, '');
    // 5. The owner of company A names B, or an app of B, in a request without an address of B.
    const app = { clientId: `tea-${randomUUID().slice(0, 8)}`, name: 'Tea', redirectUri: 'https://tea.example.test/callback', logoutUri: 'https://tea.example.test/', visibility: 'hidden', admission: 'grant_required' };
    const machine = { kind: 'service', name: 'Tea service', purpose: 'Counts the tea each day.', days: 30 };
    for (const [path, sent] of [['v1/applications', { ...app, organizationId: b.ids.organizationId }],
      ['v1/application-groups', { applicationId: b.ids.applicationId, environment: 'live', name: 'Tea apps' }],
      ['v1/machine-identities', { ...machine, organizationId: b.ids.organizationId, applications: [] }],
      ['v1/machine-identities', { ...machine, organizationId: a.ids.organizationId, applications: [{ id: b.ids.applicationId, access: 'read' }] }]] as [string, unknown][]) {
      const answer = await call(a.owner, 'POST', path, sent);
      // The same answer as for an app that does not exist.
      const unavailable = answer.status === 409 && answer.text.includes('machine_identity_app_unavailable');
      if (answer.status !== 403 && answer.status !== 404 && !unavailable) problems.push(`naming B: POST ${path} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(`naming B: POST ${path}`, answer.text, JSON.stringify(sent));
    }
    // 6. The operator pages, for the owner of a company, and for the owner of the company they are about.
    const operatorAddress = (path: string) => path.replace(/:(\w+)/g, (_all, name: string) => b.ids[name] ?? randomUUID());
    for (const [who, person] of [["A's owner", a.owner], ["B's owner", b.owner]] as const) for (const route of operatorRoutes) {
      const answer = await call(person, route.method, operatorAddress(route.path), route.method === 'GET' ? undefined : {});
      if (answer.status !== 403) problems.push(`${who}: ${route.method} ${route.path} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(`${who}: ${route.path}`, answer.text, operatorAddress(route.path));
    }
    // 7. A's app, used by James, who works for both companies and chose A for this app.
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2::text,$2::uuid)', [issuer, f.james]);
    await f.pool.query('INSERT INTO person_application_organization_choices(person_id,client_id,version,organization_id) VALUES($1,$2,1,$3)', [f.james, a.ids.clientId, a.ids.organizationId]);
    const inApp = await signedIn(f.james, a.ids.clientId), names = 'x-accesslobby-memberships-contract';
    // The website's and the operators' own pages take no other app's sign-in, whoever holds it. B's owner could open these on the website.
    const bInApp = await signedIn(b.owner, a.ids.clientId);
    for (const [bearer, list] of [[bInApp, [...companyRoutes, ...ownedReads.filter(route => routes.includes(route)), ...ownedWrites]], [inApp, operatorRoutes]] as const) for (const route of list) {
      const path = list === operatorRoutes ? operatorAddress(route.path) : address(route.path, b.ids), answer = await send(bearer, route.method, path, route.method === 'GET' ? undefined : {});
      if (answer.status !== 401 && answer.status !== 403) problems.push(`A's app: ${route.method} ${route.path} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(`A's app: ${route.path}`, answer.text, path);
    }
    for (const version of ['v0.1', 'v0.2', 'v0.3']) {
      const answer = await send(inApp, 'GET', 'v1/my-organizations', undefined, { [names]: `accesslobby.memberships.${version}` });
      assert.equal(answer.status, 200, answer.text); assert(answer.text.includes(a.ids.organizationId!), version);
      quiet(`A's app: my-organizations ${version}`, answer.text, '');
    }
    for (const [method, path, sent, statuses] of [['GET', 'v1/me', undefined, [200]], ['GET', 'v1/application-entry', undefined, [200, 403]],
      ['GET', `v1/applications/${b.ids.applicationId}/authority-notices`, undefined, [403, 404]],
      ['POST', 'v1/my-organization-access/check', { installationId: b.ids.installationId, capability: 'studio.write' }, [403, 404]]] as [string, string, unknown, number[]][]) {
      const answer = await send(inApp, method, path, sent);
      if (!statuses.includes(answer.status)) problems.push(`A's app: ${method} ${path} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(`A's app: ${path}`, answer.text, path + JSON.stringify(sent ?? ''));
    }
    // The app that both companies use, asking about B for someone of A.
    const check = async (person: string, installationId: string) => send(await signedIn(person, studioClientId), 'POST', 'v1/my-organization-access/check', { installationId, capability: 'studio.write' });
    const outsider = await check(a.member, b.ids.installationId!);
    assert.deepEqual([outsider.status, JSON.parse(outsider.text).error], [403, 'not_a_current_member']);
    for (const company of [a, b]) assert.equal((await check(company.member, company.ids.installationId!)).status, 200, 'each member in their own company');
    assert.deepEqual(problems, []);
    const after = await stored();
    // A's own key was used, and James made his choice: these are the only changes.
    for (const name of ['staff_import_keys', 'person_application_organization_choices']) { delete before[name]; delete after[name]; }
    assert.deepEqual(after, before, 'no refused request changed a stored record');

    // 8. A's service and A's agent, on every address for services, with B's records.
    const bClient = b.ids.clientId!, own = { clientId: bClient, permissionId: b.ids.personPermissionId };
    const service = await machineToken(a.ids.serviceId!), agent = await machineToken(a.ids.agentId!), bAgent = await machineToken(b.ids.agentId!), bService = await machineToken(b.ids.serviceId!);
    const platformApp = (clientId: string) => ({ ...app, clientId, name: `${secret} Shop`, redirectUri: 'https://shop.example.test/callback', logoutUri: 'https://shop.example.test/' });
    const shop = `shop-${randomUUID().slice(0, 8)}`, filed = await send(bService, 'POST', 'v1/platform-applications', platformApp(shop));
    assert(filed.status < 300, filed.text);
    const question = await send(bAgent, 'POST', 'v1/machine-changes', { ...own, summary: `${secret} asks to change a price` });
    assert.equal(question.status, 200, question.text);
    const changeId = JSON.parse(question.text).change.id as string, about = { people: [b.member], memberships: [{ personId: b.member, organizationId: b.ids.organizationId }] };
    known.push(changeId);
    const settled = await stored(), covered = new Set<string>();
    for (const [route, path, sent, statuses] of [
      ['GET v1/machine-entry', `v1/machine-entry?clientId=${bClient}`, undefined, [403]],
      ['POST v1/machine-passes', 'v1/machine-passes', { clientId: bClient }, [403]],
      ['POST v1/machine-passes', 'v1/machine-passes', own, [403]],
      ['POST v1/machine-passes', 'v1/machine-passes', { ...own, changeId }, [403]],
      ['POST v1/machine-passes', 'v1/machine-passes', { clientId: a.ids.clientId, permissionId: b.ids.personPermissionId }, [403]],
      ['POST v1/machine-changes', 'v1/machine-changes', { ...own, summary: 'Change the price of tea' }, [403]],
      ['GET v1/machine-changes/:changeId', `v1/machine-changes/${changeId}`, undefined, [403]],
      ['GET v1/platform-applications/:clientId', `v1/platform-applications/${shop}`, undefined, [403, 404]],
      ['POST v1/platform-applications/:clientId/check-address', `v1/platform-applications/${shop}/check-address`, undefined, [403, 404]],
      ['POST v1/platform-applications', 'v1/platform-applications', platformApp(shop), [403, 409]],
      ['POST v1/standing', 'v1/standing', { clientId: bClient, ...about }, [403]],
      // Nobody stands for a check here, so this address is not found for anyone.
      ['POST v1/verification-results', 'v1/verification-results', { personId: b.member }, [404]],
    ] as [string, string, unknown, number[]][]) for (const [who, bearer] of [["A's service", service], ["A's agent", agent]] as const) {
      const [method] = route.split(' ') as [string], answer = await send(bearer, method, path, sent), label = `${who}: ${route} ${JSON.stringify(sent ?? '')}`;
      covered.add(route);
      if (!statuses.includes(answer.status)) problems.push(`${label} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      quiet(label, answer.text, path + JSON.stringify(sent ?? ''));
    }
    assert.deepEqual(machineRoutes.map(({ method, path }) => `${method} ${path}`).filter(route => !covered.has(route)), [], 'Add a request for each new address for services');
    // About its own app, A's service learns nothing of people and memberships the app does not know.
    const standing = await send(service, 'POST', 'v1/standing', { clientId: a.ids.clientId, ...about });
    assert.equal(standing.status, 200, standing.text);
    assert.deepEqual([...JSON.parse(standing.text).people, ...JSON.parse(standing.text).memberships].map(item => item.standing), ['unknown', 'unknown']);
    // A service is no person: no other address takes its sign-in. And a person is no service.
    for (const route of [...companyRoutes, ...ownedReads, ...ownedWrites]) {
      const answer = await send(bService, route.method, address(route.path, b.ids), route.method === 'GET' ? undefined : {});
      if (answer.status !== 401) problems.push(`a service on ${route.method} ${route.path} answered ${answer.status}`);
    }
    for (const { method, path } of machineRoutes) {
      const answer = await call(b.owner, method, path.replace(':clientId', shop).replace(':changeId', changeId), method === 'GET' ? undefined : {});
      if (answer.status !== 401) problems.push(`a person on ${method} ${path} answered ${answer.status}`);
    }
    assert.deepEqual(await stored(), settled, 'no refused request of an app or a service changed a stored record');
    // The same requests work for B's own agent and service. A pass for B's app opens only that app.
    const pass = await send(bAgent, 'POST', 'v1/machine-passes', own);
    assert.equal(pass.status, 200, pass.text);
    for (const [clientId, status] of [[bClient, 200], [a.ids.clientId, 403]] as const) assert.equal((await send(JSON.parse(pass.text).pass, 'GET', `v1/machine-entry?clientId=${clientId}`)).status, status);
    for (const [bearer, method, path, sent] of [[bService, 'GET', `v1/machine-entry?clientId=${bClient}`], [bAgent, 'GET', `v1/machine-changes/${changeId}`],
      [bService, 'GET', `v1/platform-applications/${shop}`], [bService, 'POST', 'v1/standing', { clientId: bClient, ...about }]] as [string, string, string, unknown?][]) {
      const answer = await send(bearer, method, path, sent); assert.equal(answer.status, 200, `${path}: ${answer.text}`);
    }
    assert.deepEqual(problems, []);

    // 9. The same requests are real ones: B itself is understood on every route.
    const order = [/^GET/, /^P/, /\/retire$|\/close$/, /assignments\/:assignmentId\/end$|Id\/end$/, /members\/:personId$|member-changes$/];
    const rank = ({ method, path }: Route) => path === 'v1/organization-installations/:installationId/end' ? 9
      : `${method} ${path}`.startsWith('PATCH') || path.endsWith('/pictures/:pictureId') && method === 'DELETE' ? 1 : order.findLastIndex(pattern => pattern.test(`${method} ${path}`));
    const last = [...companyRoutes, ...ownedReads, ...ownedWrites].sort((x, y) => rank(x) - rank(y));
    // Already answered by the report just before, and records that this fixture does not have.
    const nothingThere = /invitationId\/respond$|sharing-decisions$|entry-requests\/:personId\/decline$|transfer\/cancel$|favourite$|application-tests\/:applicationId\/end$/;
    // The person asked, or the one invited, is the only one who can do these.
    const notOwner = (path: string) => /requestId\/cancel$/.test(path) ? b.member : /^v1\/invitations/.test(path) ? strangerId : b.owner;
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2::text,$2::uuid)', [issuer, strangerId]);
    let shown = 0;
    for (const route of last) {
      const answer = await call(notOwner(route.path), route.method, address(route.path, b.ids), body(route, b.ids));
      if (answer.text.includes(secret)) shown++;
      if (route.method === 'GET' ? answer.status !== 200 : answer.status >= 400 && answer.status !== 409 && !(answer.status === 404 && nothingThere.test(route.path))) {
        problems.push(`company B itself: ${route.method} ${route.path} answered ${answer.status} ${answer.text.slice(0, 120)}`);
      }
    }
    assert.deepEqual(problems, []);
    assert(shown >= 15, `the secret is really on B's own pages (${shown})`);
  } finally {
    if (api.exitCode === null) { const exited = once(api, 'exit'); api.kill('SIGTERM'); const timer = setTimeout(() => api.kill('SIGKILL'), 3000); await exited; clearTimeout(timer); }
    iam.close(); await f.close();
  }
});
