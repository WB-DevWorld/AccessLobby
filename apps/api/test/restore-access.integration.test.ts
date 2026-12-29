import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { ApplicationStore } from '../src/applications.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { DelegationStore } from '../src/delegations.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { effectiveReasons, OrganizationAssignmentStore, type Capability } from '../src/organization-assignments.js';
import { OrganizationInstallationStore } from '../src/organization-installations.js';
import { OrganizationUnitStore } from '../src/organization-units.js';
import { OrganizationSuspensionStore } from '../src/organization-suspension.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { UnitAppRuleStore } from '../src/unit-app-rules.js';
import { restoreDatabases } from './restore-databases.js';

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test('rehearsal: staff who were removed and access that was ended stay that way after a backup is put back (RST-003)', { timeout: 120_000 }, async () => {
  const rig = await restoreDatabases();
  try {
    let pool: Pool = rig.live;
    const stores = () => { const organizations = new OrganizationStore(pool); return { organizations, apps: new ApplicationStore(pool, ['accesslobby-web']), installations: new OrganizationInstallationStore(pool),
      assignments: new OrganizationAssignmentStore(pool), delegations: new DelegationStore(pool), units: new OrganizationUnitStore(organizations), rules: new UnitAppRuleStore(pool) }; };
    let s = stores();
    const names = ['publisher', 'owner', 'oldOwner', 'newOwner', 'clerk', 'again', 'lowered', 'packer', 'buyer', 'keeper', 'helper', 'invited', 'accepted', 'returned', 'reviewer', 'operator', 'exOperator', 'cheat'] as const;
    const who = Object.fromEntries(names.map(name => [name, randomUUID()])) as Record<typeof names[number], string>;
    await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [Object.values(who)]);
    const now = Math.floor(Date.now() / 1000), auth: AuthenticatedSubject = { issuer: 'https://iam.restore.example.test/realms/fixture', subject: randomUUID(), sid: randomUUID(), client: 'accesslobby-web', issuedAt: now - 1, expiresAt: now + 600 };
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, who.owner]);
    for (const [person, role] of [[who.operator, 'identity_operator'], [who.exOperator, 'identity_operator'], [who.exOperator, 'support_reader']] as const) await manageOperatorRole(pool, person, 'grant', role, 'restore-access-fixture');

    // Before the backup: a shop with staff, an app they use, a team, and a second shop that will be handed over.
    const publisher = await s.organizations.create(who.publisher, 'Shop platform'), shop = await s.organizations.create(who.owner, 'Ama Shop'), handed = await s.organizations.create(who.oldOwner, 'Kofi Shop');
    const [stopped, freed] = [await s.organizations.create(who.cheat, 'Not a Bank Shop'), await s.organizations.create(who.cheat, 'Cleared Shop')];
    const standing = (organization: { id: string; name: string }, status: 'active' | 'suspended', expectedVersion: string) => new OrganizationSuspensionStore(pool, new OperatorStore(pool))
      .change(who.operator, organization.id, { status, reason: status === 'suspended' ? 'fraud' : null, reference: 'case:7', expectedVersion, confirmationName: status === 'suspended' ? organization.name : null });
    const join = (organization: string, person: string, role = 'member') => pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [organization, person, role]);
    for (const person of [who.clerk, who.again, who.packer, who.buyer, who.keeper, who.helper]) await join(shop.id, person);
    await join(shop.id, who.lowered, 'administrator'); await join(handed.id, who.newOwner);
    const { id: app } = await s.apps.request(who.publisher, { clientId: 'shop-desk', name: 'Shop desk', redirectUri: 'https://desk.example.test/callback', logoutUri: 'https://desk.example.test/', visibility: 'hidden', admission: 'grant_required', organizationId: publisher.id });
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app]);
    for (const person of [who.clerk, who.returned, who.keeper]) await s.apps.grant(who.publisher, app, person, undefined);
    const install = async (organization: string, owner: string, place: string) => {
      const offered = (await s.installations.offer(who.publisher, app, { customerOrganizationId: organization })).installation;
      return (await s.installations.decide(owner, offered.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: place })).installation.id;
    };
    const desk = await install(shop.id, who.owner, 'shop/ama'), otherDesk = await install(handed.id, who.oldOwner, 'shop/kofi');
    const term = async (person: string, organization = shop.id) => (await pool.query<{ id: string }>('SELECT id FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2 AND ended_at IS NULL', [organization, person])).rows[0]?.id;
    const revision = async () => (await s.assignments.list(who.owner, desk)).authorityRevision;
    const give = async (person: string, capability: Capability, days = 30) => (await s.assignments.addReason(who.owner, desk, { termId: await term(person), capability, expectedAuthorityRevision: await revision(), expiresAt: inDays(days), source: { kind: 'direct' } })).id;
    const take = async (id: string) => s.assignments.endReason(who.owner, desk, id, { expectedAuthorityRevision: await revision() });
    for (const person of [who.clerk, who.again, who.keeper]) await give(person, 'sales.read');
    const packing = await give(who.packer, 'studio.write'), buying = await give(who.buyer, 'finance');
    const lent = (await s.delegations.delegate(who.buyer, desk, { delegatePersonId: who.helper, capability: 'finance', endsAt: inDays(5) })).delegation.id;
    const team = (await s.units.create(who.owner, shop.id, { kind: 'team', name: 'Packers', parentId: null }, auth)).id;
    await s.units.changeMembers(who.owner, shop.id, team, { change: 'add', personIds: [who.packer, who.keeper] }, auth);
    const rule = (await s.rules.addToUnit(who.owner, shop.id, team, { installationId: desk, capabilities: ['project.read'], days: 60 })).id;
    const invitation = (await s.organizations.invite(who.lowered, shop.id, who.invited, 'member')).id, accepted = (await s.organizations.invite(who.owner, shop.id, who.accepted, 'member')).id;
    const robot = randomUUID(), key = randomUUID();
    await pool.query(`INSERT INTO machine_identities(id,kind,name,purpose,owner_organization_id,created_by,responsible_person_id,expires_at,status,decided_by,decided_at,decision_reference)
      VALUES($1,'service','Stock counter','Counts the stock of the shop.',$2,$3,$3,now()+interval '30 days','approved',$4,now(),'ticket:1')`, [robot, publisher.id, who.publisher, who.reviewer]);
    await pool.query("INSERT INTO application_keys(id,application_id,public_key,key_id,added_by) VALUES($1,$2,'{\"kty\":\"EC\"}',$3,$4)", [key, app, 'k'.repeat(43), who.publisher]);
    await pool.query('INSERT INTO application_key_settings(application_id,required,revision,applied_revision) VALUES($1,true,3,3)', [app]);

    const both = await rig.backup(pool); pool = both.live; s = stores();

    // After the backup: people are removed, some come back, and access ends in every way there is.
    await s.organizations.leaveOrRemove(who.owner, shop.id, who.clerk);
    await s.organizations.leaveOrRemove(who.owner, shop.id, who.again);
    await pool.query("UPDATE organization_memberships SET status='active',ended_at=NULL,joined_at=now() WHERE organization_id=$1 AND person_id=$2", [shop.id, who.again]); await give(who.again, 'sales.read');
    await s.organizations.changeRole(who.owner, shop.id, who.lowered, 'member');
    await take(packing); await take(buying); await give(who.buyer, 'finance', 90); // Renewed: the buyer keeps it.
    await s.delegations.endDelegation(who.owner, desk, lent);
    await s.units.changeMembers(who.owner, shop.id, team, { change: 'remove', personIds: [who.packer] }, auth);
    await s.organizations.changeRole(who.oldOwner, handed.id, who.newOwner, 'owner'); await s.organizations.leaveOrRemove(who.newOwner, handed.id, who.oldOwner);
    await s.installations.end(who.newOwner, otherDesk, { expectedRevision: '2' });
    for (const person of [who.clerk, who.returned]) await s.apps.revoke(who.publisher, app, person);
    await s.apps.grant(who.publisher, app, who.returned, undefined);
    await pool.query("UPDATE organization_invitations SET status='accepted',decided_at=now() WHERE id=$1", [accepted]); await join(shop.id, who.accepted); await s.organizations.leaveOrRemove(who.owner, shop.id, who.accepted);
    await pool.query("UPDATE machine_identities SET status='stopped',stopped_by=$2,stopped_at=now(),version=version+1 WHERE id=$1", [robot, who.publisher]);
    await pool.query('UPDATE application_keys SET removed_by=$2,removed_at=now() WHERE id=$1', [key, who.publisher]);
    await manageOperatorRole(pool, who.exOperator, 'revoke', 'identity_operator', 'ticket:left');

    await standing(stopped, 'suspended', '0');
    await standing(freed, 'suspended', '0'); await standing(freed, 'active', '1'); // Lifted again: it stays open.

    const taken = rig.cli('live', ['take']);
    assert.equal(taken.status, 0, taken.stderr);
    assert.doesNotMatch(taken.stdout, /Shop|Packers|Stock|example/, 'the record holds no names or addresses');

    pool = both.restored; s = stores();
    const can = async (person: string, capability: Capability) => {
      const id = await term(person), db = await pool.connect();
      try { return !!id && (await effectiveReasons(db, desk, id, capability)).length > 0; } finally { db.release(); }
    };
    const access = async () => Object.fromEntries(await Promise.all(([['clerk', 'sales.read'], ['again', 'sales.read'], ['keeper', 'sales.read'], ['packer', 'studio.write'], ['packer', 'project.read'], ['keeper', 'project.read'], ['buyer', 'finance'], ['helper', 'finance']] as const)
      .map(async ([person, capability]) => [`${person} ${capability}`, await can(who[person], capability)])));
    assert(Object.values(await access()).every(Boolean), 'the backup gives everything back');

    // Somebody who lost the role may not repeat the record, although the backup says they still have it.
    assert.match(rig.cli('restored', ['apply', '--operator', who.exOperator, '--reference', 'ticket:restore'], taken.stdout).stderr, /identity_operator_required/);
    const options = ['--operator', who.operator, '--reference', 'ticket:restore'], run = (command: string) => { const done = rig.cli('restored', [command, ...options], taken.stdout); assert.equal(done.status, 0, done.stderr); return JSON.parse(done.stdout); };
    const checked = run('check');
    assert(Object.values(await access()).every(Boolean), 'checking changes nothing');
    const applied = run('apply');
    assert.deepEqual(applied.changes, checked.changes);
    assert.deepEqual(applied.changes, { sharingStopped: 0, organizationSharingStopped: 0, agentPermissionsEnded: 0, requestEmailsStopped: 0, mergesStopped: 0, peopleSuspended: 0, organizationsSuspended: 1, deletionRequestsAdded: 0, deletionRequestsClosed: 0,
      membershipsEnded: 1, rolesLowered: 1, grantsRevoked: 1, installationsEnded: 1, accessEnded: 3, invitationsClosed: 2, operatorRolesRevoked: 1, machinesStopped: 1, machinePermissionsEnded: 0, keysRemoved: 1 });
    // The old owner is the only owner the backup knows, so a person decides about that shop.
    assert.deepEqual(applied.needsAttention, [{ kind: 'last_owner', organizationId: handed.id, personId: who.oldOwner }, { kind: 'app_without_key', applicationId: app }]);

    assert.deepEqual(await access(), { 'clerk sales.read': false, 'again sales.read': true, 'keeper sales.read': true, 'packer studio.write': false, 'packer project.read': false, 'keeper project.read': true, 'buyer finance': true, 'helper finance': false });
    const one = async (sql: string, values: unknown[]) => Object.values((await pool.query(sql, values)).rows[0])[0];
    const role = (person: string) => one("SELECT role||' '||status FROM organization_memberships WHERE organization_id=$1 AND person_id=$2", [shop.id, person]);
    assert.deepEqual([await role(who.clerk), await role(who.lowered), await role(who.again)], ['member removed', 'member active', 'member active']);
    const grant = (person: string) => one('SELECT status FROM application_grants WHERE application_id=$1 AND person_id=$2', [app, person]);
    assert.deepEqual([await grant(who.clerk), await grant(who.returned), await grant(who.keeper)], ['revoked', 'active', 'active'], 'a grant given again stays');
    assert.deepEqual([await one('SELECT state FROM organization_installations WHERE id=$1', [otherDesk]), await one('SELECT status FROM organization_invitations WHERE id=$1', [invitation]),
      await one('SELECT status FROM organization_invitations WHERE id=$1', [accepted]), await one('SELECT status FROM machine_identities WHERE id=$1', [robot]),
      await one('SELECT revision>applied_revision FROM application_key_settings WHERE application_id=$1', [app])], ['ended', 'revoked', 'revoked', 'stopped', true]);
    assert.equal(await one('SELECT ended_at IS NULL FROM organization_unit_app_rules WHERE id=$1', [rule]), true, 'the rule goes on for the rest of the team');

    const standings = () => Promise.all([stopped, freed].map(row => one('SELECT status FROM organizations WHERE id=$1', [row.id])));
    assert.deepEqual(await standings(), ['suspended', 'active']);
    assert.deepEqual(Object.values((await pool.query('SELECT version::int,reason,reference,changed_by FROM organization_standing_changes WHERE organization_id=$1', [stopped.id])).rows[0]), [1, 'fraud', 'case:7', who.operator]);
    // A record made before suspended organizations were in it still works, and says so.
    const { suspendedOrganizations: _, ...before } = JSON.parse(taken.stdout), older = JSON.parse(rig.cli('restored', ['check', ...options], JSON.stringify(before)).stdout);
    assert.deepEqual([older.suspendedOrganizationsIncluded, checked.suspendedOrganizationsIncluded], [false, true]);

    const again = run('apply');
    assert(Object.values(again.changes).every(count => count === 0), 'a repeat changes nothing');
    // What is given afterwards is newer than the record.
    await s.organizations.changeRole(who.owner, shop.id, who.lowered, 'administrator');
    await pool.query("UPDATE organization_memberships SET status='active',ended_at=NULL WHERE organization_id=$1 AND person_id=$2", [shop.id, who.clerk]); await give(who.clerk, 'sales.read');
    await s.apps.grant(who.publisher, app, who.clerk, undefined);
    await standing(stopped, 'active', '1');
    assert(Object.values(run('apply').changes).every(count => count === 0));
    assert.deepEqual(await standings(), ['active', 'active']);
    assert.deepEqual([await role(who.lowered), await role(who.clerk), await can(who.clerk, 'sales.read'), await grant(who.clerk)], ['administrator active', 'member active', true, 'active']);
  } finally { await rig.close(); }
});
