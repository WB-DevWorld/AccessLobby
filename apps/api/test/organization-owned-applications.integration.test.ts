import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { ApplicationSignupStore } from '../src/application-signup.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { applicationConfigurationHash, type ReviewApplicationRow } from '../src/application-reviews.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const appFails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

test('an organization owns its app: owners and administrators manage it, and a person who leaves loses it (OWN-001)', live, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const apps = new ApplicationStore(pool, ['accesslobby-web']);
  const signup = new ApplicationSignupStore(pool, new OperatorStore(pool));
  const organizations = new OrganizationStore(pool);
  const [founder, admin, member, stranger, successor, deputy] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
  try {
    await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[founder, admin, member, stranger, successor, deputy]]);
    const org = await organizations.create(founder, 'Handover test company');
    await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
      VALUES($1,$2,'administrator','active'),($1,$3,'member','active'),($1,$4,'owner','active'),($1,$5,'administrator','active')`, [org.id, admin, member, successor, deputy]);
    const input = (clientId: string) => ({ clientId, name: 'Company app', redirectUri: `https://${clientId}.example.test/callback`,
      logoutUri: `https://${clientId}.example.test/`, visibility: 'discoverable', admission: 'grant_required' });

    // Only the organization's owners and administrators register an app for it.
    await assert.rejects(apps.request(member, { ...input('org-member-try'), organizationId: org.id }), appFails(403, 'organization_permission_denied'));
    await assert.rejects(apps.request(stranger, { ...input('org-stranger-try'), organizationId: org.id }), appFails(403, 'organization_permission_denied'));
    await assert.rejects(apps.request(founder, { ...input('org-bad-id'), organizationId: 'not-an-id' }), appFails(400, 'invalid_organization'));
    const owned = await apps.request(founder, { ...input('org-company-app'), organizationId: org.id });
    assert.equal(owned.organizationId, org.id);
    const personal = await apps.request(founder, input('org-founder-own'));
    assert.equal(personal.organizationId, null);

    // Every current owner and administrator sees the company app; a member and a stranger do not.
    const listed = (person: string) => apps.mine(person).then(rows => rows.map(row => (row as { clientId: string }).clientId).sort());
    assert.deepEqual(await listed(founder), ['org-company-app', 'org-founder-own']);
    assert.deepEqual(await listed(admin), ['org-company-app']);
    assert.deepEqual(await listed(member), []);
    assert.deepEqual(await listed(stranger), []);
    const row = (await apps.mine(admin))[0] as { organizationId: string; organizationName: string };
    assert.equal(row.organizationId, org.id);
    assert.equal(row.organizationName, 'Handover test company');

    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=ANY($1::uuid[])",
      [[owned.id, personal.id]]);
    // Managers grant entry and see sign-up; a member cannot; the personal app stays the founder's alone.
    assert.equal((await apps.grant(admin, owned.id, member, undefined)).status, 'active');
    await assert.rejects(apps.grant(member, owned.id, stranger, undefined), appFails(404, 'application_not_found'));
    assert.equal((await signup.ownerDetail(admin, owned.id)).canChange, true);
    await assert.rejects(signup.ownerDetail(member, owned.id), appFails(404, 'application_not_found'));
    await assert.rejects(apps.grant(admin, personal.id, member, undefined), appFails(404, 'application_not_found'));

    // The founder leaves: the company keeps the app, the founder no longer manages it.
    await organizations.leaveOrRemove(founder, org.id, founder);
    assert.deepEqual(await listed(founder), ['org-founder-own']);
    await assert.rejects(apps.grant(founder, owned.id, stranger, undefined), appFails(404, 'application_not_found'));
    await assert.rejects(apps.revoke(founder, owned.id, member), appFails(404, 'application_not_found'));
    await assert.rejects(signup.ownerDetail(founder, owned.id), appFails(404, 'application_not_found'));
    assert.equal((await apps.revoke(successor, owned.id, member)).status, 'revoked');

    // A demoted administrator loses the app too.
    await organizations.changeRole(successor, org.id, admin, 'member');
    assert.deepEqual(await listed(admin), []);
    await assert.rejects(apps.grant(admin, owned.id, member, undefined), appFails(404, 'application_not_found'));
  } finally { await close(); }
});

test('the configuration hash of a personal app is unchanged by organization ownership support', () => {
  const row = { id: randomUUID(), client_id: 'hash-app', name: 'Hash app', owner_person_id: randomUUID(), status: 'requested',
    trust_class: 'unreviewed', platform: 'web', redirect_uri: 'https://hash.example.test/callback', logout_uri: 'https://hash.example.test/',
    backchannel_logout_uri: null, visibility: 'hidden', admission: 'grant_required', origin_challenge: 'c', origin_verified_at: null,
    origin_verified_host: null, review_revision: 1 } satisfies ReviewApplicationRow;
  assert.equal(applicationConfigurationHash({ ...row, owner_organization_id: null }), applicationConfigurationHash(row));
  assert.notEqual(applicationConfigurationHash({ ...row, owner_organization_id: randomUUID() }), applicationConfigurationHash(row));
});
