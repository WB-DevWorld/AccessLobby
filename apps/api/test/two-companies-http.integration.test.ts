import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { limitToOrganization } from '../src/company-scope.js';
import { testRuntimeRole } from './isolated-database.js';
import { companyAccessFixture } from './company-access-fixture.js';

/**
 * SEC-010. Every route about one company, called for company B by people who
 * do not belong to it, over HTTP and with requests that work for B itself. The
 * routes come from route-table.txt, so a new one fails here until it has a
 * request in `bodies` below.
 */
const secret = 'Kestrel'; // In every text of company B, and nowhere else.
const day = 86_400_000;
type Ids = Record<string, string>;
type Company = { ids: Ids; owner: string; member: string; key: string };
type Route = { method: string; path: string };

const routes: Route[] = readFileSync(new URL('./route-table.txt', import.meta.url), 'utf8').trim().split('\n')
  .map(line => line.split(' ')).filter(([, , caller]) => caller === 'accesslobby-web').map(([method, path]) => ({ method: method!, path: path! }));
const companyRoutes = routes.filter(({ path }) => /:(organizationId|installationId|invitationId|transferId)/.test(path));
/** Reads of things a company owns that carry no company in their address. */
const ownedReads = routes.filter(({ method, path }) => method === 'GET' && /:(applicationId|identityId)/.test(path) && !path.includes('sharing-permissions') &&
  !path.includes(':pictureId'));
const queries: Record<string, string> = { 'v1/organizations/:organizationId/member-changes': '?change=remove&person=:personId',
  'v1/organizations/:organizationId/units/:unitId/people': '?list=members', 'v1/organizations/:organizationId/member-names': '?ids=:personId' };

/** A complete request for each write, with the record's own ids. `null`: the route takes no body. */
const bodies: Record<string, ((ids: Ids) => unknown) | null> = {
  'PATCH v1/organizations/:organizationId/members/:personId': () => ({ role: 'administrator' }),
  'DELETE v1/organizations/:organizationId/members/:personId': null,
  'PATCH v1/organizations/:organizationId/profile': () => ({ organizationType: null, businessCategory: null }),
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
};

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
  const signedIn = async (person: string) => {
    if (!tokens.has(person)) {
      const now = Math.floor(Date.now() / 1000);
      tokens.set(person, await new SignJWT({ azp: 'accesslobby-web', sid: randomUUID(), auth_time: now, typ: 'Bearer' }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
        .setIssuer(issuer).setAudience('fixture-api').setSubject(person).setIssuedAt(now).setExpirationTime('1h').sign(privateKey));
    }
    return tokens.get(person)!;
  };
  const send = async (bearer: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}/${path}`, { method, headers: { authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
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
  const strangerId = randomUUID();

  /** The same records in each company; only B's carry the secret. */
  const fill = async (orgId: string, owner: string, installationId: string, word: string): Promise<Company> => {
    const member = randomUUID(), slug = word.toLowerCase(), org = `v1/organizations/${orgId}`, app = `v1/organization-installations/${installationId}`;
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [member]);
    for (const person of [owner, member]) await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2::text,$2::uuid)', [issuer, person]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [orgId, member]);
    await f.pool.query(`INSERT INTO staff_import_settings(organization_id,status,domains,changed_by,reference) VALUES($1,'on',$2,$3,'ticket:1')`, [orgId, [`${slug}.example.test`], owner]);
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
    const identityId = randomUUID();
    await f.pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,expires_at)
      VALUES($1,'ai_agent',$2,$3,$4,$5,$5,now()+interval '30 days')`, [identityId, `${word} Agent`, `${word} answers questions`, orgId, owner]);
    const id = async (table: string, extra = '') => (await one(`SELECT id FROM ${table} WHERE organization_id=$1 ${extra} LIMIT 1`, orgId)).id!;
    return { owner, member, key, ids: { organizationId: orgId, installationId, unitId, groupId, termId, personId: member, ownerId: owner, strangerId, kind: 'billing', applicationId: owned.id, identityId,
      contactName: `${word} Billing`, contactEmail: `billing@${slug}.example.test`,
      assignmentId: await id('organization_assignments', `AND source_kind='direct' AND term_id='${termId}'`), requestId: await id('organization_access_requests'), reviewId: await id('access_reviews'),
      jobRuleId: await id('organization_job_rules'), unitRuleId: await id('organization_unit_app_rules'), delegationId: await id('organization_delegations'), keyId: await id('staff_import_keys'),
      staffId: await id('staff_import_people'), personInvitationId: await id('organization_invitations'),
      emailInvitationId: await id('organization_email_invitations', "AND email LIKE 'guest@%'"), transferId: (await one('SELECT id FROM application_transfers WHERE to_organization_id=$1', orgId)).id!,
      unitRevision: (await one('SELECT revision::text FROM organization_units WHERE id=$1', unitId)).revision!,
      installationRevision: (await one('SELECT revision::text FROM organization_installations WHERE id=$1', installationId)).revision!,
      groupRevision: (await one('SELECT revision::text FROM assignment_groups WHERE id=$1', groupId)).revision!, authorityRevision: await revision() } };
  };
  /** The value of one parameter: two kinds of rule and of invitation share a name. */
  const value = (path: string, name: string, ids: Ids) => ids[name === 'ruleId' ? path.includes('/units/') ? 'unitRuleId' : 'jobRuleId'
    : name === 'invitationId' ? path.includes('/email-invitations/') ? 'emailInvitationId' : 'personInvitationId' : name] ?? assert.fail(`${path}: no ${name}`);
  const address = (path: string, ids: Ids) => (path + (queries[path] ?? '')).replace(/:(\w+)/g, (_all, name: string) => value(path, name, ids));
  const body = ({ method, path }: Route, ids: Ids) => {
    if (method === 'GET') return undefined;
    const make = bodies[`${method} ${path}`];
    assert(make !== undefined, `Add a request for the new route ${method} ${path} to this test`);
    return make?.(ids);
  };
  /** Everything stored about companies, so that a refused request can be shown to have changed nothing. */
  const tables = (await f.pool.query<{ name: string }>(`SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema,table_name)
    WHERE c.table_schema=$1 AND t.table_type='BASE TABLE' AND c.column_name IN ('organization_id','installation_id','owner_organization_id','to_organization_id','review_id','rule_id') GROUP BY 1 ORDER BY 1`, [schema])).rows.map(row => row.name);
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
    const before = await stored();

    // 1. Company B's own addresses, from the owner and a member of A, and from the app's publisher.
    for (const route of [...companyRoutes, ...ownedReads]) {
      await refused("A's owner", a.owner, route, b.ids);
      await refused("A's member", a.member, route, b.ids);
      // The publisher may end an installation and look up a term in it: that is its side of the app.
      if (!/installationId\/(end|members\/:personId\/term)$/.test(route.path)) await refused('the publisher', f.publisherOwner, route, b.ids);
    }
    // 2. A's own address with a record of B inside it, one parameter or field at a time.
    for (const route of companyRoutes.filter(({ path }) => /:(organizationId|installationId)/.test(path))) {
      const outer = route.path.includes(':organizationId') ? 'organizationId' : 'installationId';
      const inner = [...route.path.matchAll(/:(\w+)/g)].map(match => match[1]!).filter(name => name !== outer && name !== 'kind');
      if (route.method === 'GET' && !inner.length) continue;
      const mixed = { ...b.ids, [outer]: a.ids[outer]!, installationRevision: a.ids.installationRevision!, authorityRevision: a.ids.authorityRevision! };
      const sent = JSON.stringify(body(route, mixed) ?? '');
      if (!inner.length && !known.some(id => sent.includes(id))) continue;
      const answer = await call(a.owner, route.method, address(route.path, mixed), body(route, mixed)), label = `mixed: ${route.method} ${route.path}`;
      // Names for people who are not in the company are left out of an ordinary answer.
      if (answer.status < 400 && !/member-names$/.test(route.path) || answer.status === 400 || answer.status >= 500) problems.push(`${label} answered ${answer.status} ${answer.text.slice(0, 120)}`);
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
    assert.deepEqual(problems, []);
    const after = await stored();
    // A's own key was used: that is the only change.
    delete before.staff_import_keys; delete after.staff_import_keys;
    assert.deepEqual(after, before, 'no refused request changed a stored record');

    // 5. The same requests are real ones: B itself is understood on every route.
    const order = [/^GET/, /^P/, /\/retire$|\/close$/, /assignments\/:assignmentId\/end$|Id\/end$/, /members\/:personId$|member-changes$/];
    const rank = ({ method, path }: Route) => path === 'v1/organization-installations/:installationId/end' ? 9
      : `${method} ${path}`.startsWith('PATCH') ? 1 : order.findLastIndex(pattern => pattern.test(`${method} ${path}`));
    const own = [...companyRoutes, ...ownedReads].sort((x, y) => rank(x) - rank(y));
    // Already answered by the report just before, and a question that this fixture never asked.
    const nothingThere = /invitationId\/respond$|sharing-decisions$/;
    // The person asked, or the one invited, is the only one who can do these.
    const notOwner = (path: string) => /requestId\/cancel$/.test(path) ? b.member : /^v1\/invitations/.test(path) ? strangerId : b.owner;
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2::text,$2::uuid)', [issuer, strangerId]);
    let shown = 0;
    for (const route of own) {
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
