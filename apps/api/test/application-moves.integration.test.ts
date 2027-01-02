import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationMoveScheduler, ApplicationMoveStore, applicationMovesContract } from '../src/application-moves.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OrganizationInstallationStore } from '../src/organization-installations.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const fails = (status: number, code: string) => (error: unknown) => error instanceof ApplicationError && error.status === status && error.code === code;
const live = { skip: !process.env.TEST_DATABASE_URL };
const issuer = 'https://moves.fixture.invalid/realms/owned';

async function fixture() {
  const db = await openIsolatedDatabase();
  const now = Math.floor(Date.now() / 1000);
  const signIn = async (signedInSecondsAgo = 30) => {
    const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now, expiresAt: now + 300,
      authTime: now - signedInSecondsAgo };
    return { actor, id: (await new PostgresIdentityStore(db.pool).resolve(actor)).id };
  };
  const [owner, secondOwner, administrator, member, stranger, buyer] = [await signIn(), await signIn(), await signIn(), await signIn(), await signIn(), await signIn()];
  const organizations = new OrganizationStore(db.pool);
  const from = await organizations.create(owner.id, 'Old company');
  const to = await organizations.create(buyer.id, 'New company');
  const join = (org: string, person: string, role: string) => db.pool.query(
    "INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [org, person, role]);
  await join(from.id, administrator.id, 'administrator');
  await join(from.id, member.id, 'member');
  await join(to.id, owner.id, 'member');
  const app = await new ApplicationStore(db.pool, ['accesslobby-web']).request(owner.id, { clientId: `moves-${randomUUID().slice(0, 8)}`, name: 'Moving app',
    redirectUri: 'https://moving.example.test/callback', logoutUri: 'https://moving.example.test/', visibility: 'discoverable', admission: 'authenticated_open',
    organizationId: from.id });
  await db.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
  const moves = new ApplicationMoveStore(db.pool, { waitingSeconds: 1 });
  const owners = async (org: string) => (await db.pool.query<{ owner_organization_id: string | null; owner_person_id: string; client_id: string; redirect_uri: string }>(
    'SELECT owner_organization_id,owner_person_id,client_id,redirect_uri FROM applications WHERE id=$1', [org])).rows[0]!;
  return { ...db, signIn, owner, secondOwner, administrator, member, stranger, buyer, from, to, join, app, moves, organizations, read: owners };
}

test('an app moves to another company only when both sides agree and the waiting time passes (OWN-005)', live, async () => {
  const f = await fixture();
  try {
    await f.join(f.from.id, f.secondOwner.id, 'owner');
    const view = await f.moves.forApplication(f.owner.id, f.app.id, f.owner.actor);
    assert.deepEqual([view.contract, view.canStart, view.recentSignIn, view.move], [applicationMovesContract, true, true, null]);
    assert.deepEqual(view.choices.organizations.map(o => o.id), [f.to.id], 'only companies the owner belongs to, not the current one');

    // Only an owner, with a fresh sign-in, and only to a company they belong to.
    await assert.rejects(f.moves.start(f.administrator.id, f.app.id, { organizationId: f.to.id }, f.administrator.actor), fails(403, 'owners_only'));
    await assert.rejects(f.moves.start(f.stranger.id, f.app.id, { organizationId: f.to.id }, f.stranger.actor), fails(404, 'application_not_found'));
    const stale = { ...f.owner.actor, authTime: f.owner.actor.authTime - 3600 };
    await assert.rejects(f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, stale), fails(403, 'recent_sign_in_required'));
    const elsewhere = await f.organizations.create(f.stranger.id, 'Unrelated company');
    await assert.rejects(f.moves.start(f.owner.id, f.app.id, { organizationId: elsewhere.id }, f.owner.actor), fails(404, 'organization_not_found'));
    for (const bad of [{}, { organizationId: 'x' }, { organizationId: f.to.id, personId: f.member.id }, null]) {
      await assert.rejects(f.moves.start(f.owner.id, f.app.id, bad, f.owner.actor), fails(400, 'invalid_application_move'));
    }

    const started = await f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor);
    assert.deepEqual([started.move.status, started.move.secondOwner, started.move.youCan], ['agreeing', { agreedBy: null }, ['cancel']]);
    await assert.rejects(f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor), fails(409, 'application_move_open'));
    const id = started.move.id;

    // The starter cannot be the second owner; a stranger learns nothing; an administrator of the old company cannot agree.
    await assert.rejects(f.moves.decide(f.owner.id, id, { decision: 'agree' }, f.owner.actor), fails(403, 'move_decision_not_yours'));
    await assert.rejects(f.moves.decide(f.stranger.id, id, { decision: 'accept' }, f.stranger.actor), fails(404, 'application_move_not_found'));
    await assert.rejects(f.moves.decide(f.administrator.id, id, { decision: 'agree' }, f.administrator.actor), fails(404, 'application_move_not_found'));

    // The receiving company accepts; the move still waits for the second owner.
    const accepted = await f.moves.decide(f.buyer.id, id, { decision: 'accept' }, f.buyer.actor);
    assert.equal(accepted.move.status, 'agreeing');
    const incoming = await f.moves.forOrganization(f.buyer.id, f.to.id, f.buyer.actor);
    assert.deepEqual([incoming.arriving.length, incoming.leaving.length], [1, 0]);
    const outgoing = await f.moves.forOrganization(f.secondOwner.id, f.from.id, f.secondOwner.actor);
    assert.deepEqual(outgoing.leaving[0]?.youCan, ['agree', 'cancel']);
    const agreed = await f.moves.decide(f.secondOwner.id, id, { decision: 'agree' }, f.secondOwner.actor);
    assert.equal(agreed.move.status, 'waiting');
    assert.ok(agreed.move.completesAt);
    assert.equal((await f.read(f.app.id)).owner_organization_id, f.from.id, 'nothing changes during the waiting time');

    await new Promise(resolve => setTimeout(resolve, 1100));
    const listed = await f.pool.query("INSERT INTO application_directory_entries(application_id,description,listed) VALUES($1,'A listed app for the move test',true)", [f.app.id]);
    assert.equal(listed.rowCount, 1);
    const before = await f.read(f.app.id);
    assert.equal(await new ApplicationMoveScheduler(f.moves).runOnce(), 1);
    const after = await f.read(f.app.id);
    assert.deepEqual([after.owner_organization_id, after.owner_person_id, after.client_id, after.redirect_uri],
      [f.to.id, before.owner_person_id, before.client_id, before.redirect_uri], 'only the owning company changes');
    assert.equal((await f.pool.query('SELECT listed FROM application_directory_entries WHERE application_id=$1', [f.app.id])).rows[0].listed, false);
    const events = (await f.pool.query<{ action: string }>("SELECT action FROM application_events WHERE application_id=$1 AND action LIKE 'application.move_%' ORDER BY id", [f.app.id])).rows;
    assert.deepEqual(events.map(e => e.action), ['application.move_started', 'application.move_accepted', 'application.move_agreed', 'application.move_completed']);
    // The old company's people no longer manage it; the new company's do.
    await assert.rejects(f.moves.forApplication(f.owner.id, f.app.id, f.owner.actor), fails(404, 'application_not_found'));
    assert.equal((await f.moves.forApplication(f.buyer.id, f.app.id, f.buyer.actor)).lastMove?.status, 'completed');
    // The row is history now.
    await assert.rejects(f.pool.query("UPDATE application_moves SET status='cancelled',closed_by=$2 WHERE id=$1", [id, f.owner.id]), /only moves forward/);
    await assert.rejects(f.pool.query('DELETE FROM application_moves WHERE id=$1', [id]), /never removed/);
  } finally { await f.close(); }
});

test('any owner of the old company can cancel during the waiting time, and a move to a person needs that person (OWN-005)', live, async () => {
  const f = await fixture();
  try {
    // With one owner no second owner is needed; the member accepts for themselves.
    await assert.rejects(f.moves.start(f.owner.id, f.app.id, { personId: f.stranger.id }, f.owner.actor), fails(404, 'person_not_found'));
    const started = await f.moves.start(f.owner.id, f.app.id, { personId: f.member.id }, f.owner.actor);
    assert.equal(started.move.secondOwner, null);
    await assert.rejects(f.moves.decide(f.administrator.id, started.move.id, { decision: 'accept' }, f.administrator.actor), fails(404, 'application_move_not_found'));
    const offered = await f.moves.forPerson(f.member.id, f.member.actor);
    assert.deepEqual(offered.moves.map(m => [m.id, m.youCan]), [[started.move.id, ['accept', 'decline']]]);
    const waiting = await f.moves.decide(f.member.id, started.move.id, { decision: 'accept' }, f.member.actor);
    assert.equal(waiting.move.status, 'waiting');
    // Cancelling needs no fresh sign-in, so stopping a move is always easy.
    const stale = { ...f.owner.actor, authTime: f.owner.actor.authTime - 3600 };
    const cancelled = await f.moves.decide(f.owner.id, started.move.id, { decision: 'cancel' }, stale);
    assert.equal(cancelled.move.status, 'cancelled');
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(await new ApplicationMoveScheduler(f.moves).runOnce(), 0);
    assert.equal((await f.read(f.app.id)).owner_organization_id, f.from.id);

    // Again; this time the person leaves the company before the waiting time ends, so the move stops.
    const again = await f.moves.start(f.owner.id, f.app.id, { personId: f.member.id }, f.owner.actor);
    await f.moves.decide(f.member.id, again.move.id, { decision: 'accept' }, f.member.actor);
    await f.pool.query("UPDATE organization_memberships SET status='removed' WHERE organization_id=$1 AND person_id=$2", [f.from.id, f.member.id]);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(await new ApplicationMoveScheduler(f.moves).runOnce(), 1);
    assert.equal((await f.pool.query('SELECT status FROM application_moves WHERE id=$1', [again.move.id])).rows[0].status, 'stopped');
    assert.equal((await f.read(f.app.id)).owner_organization_id, f.from.id);

    // A third time to the administrator, who becomes the personal owner.
    const third = await f.moves.start(f.owner.id, f.app.id, { personId: f.administrator.id }, f.owner.actor);
    await assert.rejects(f.moves.decide(f.administrator.id, third.move.id, { decision: 'accept' }, { ...f.administrator.actor, authTime: 1 }),
      fails(403, 'recent_sign_in_required'));
    await f.moves.decide(f.administrator.id, third.move.id, { decision: 'accept' }, f.administrator.actor);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(await new ApplicationMoveScheduler(f.moves).runOnce(), 1);
    const after = await f.read(f.app.id);
    assert.deepEqual([after.owner_organization_id, after.owner_person_id], [null, f.administrator.id]);
  } finally { await f.close(); }
});

test('an outside app cannot move, and the app side of company installations follows the new owner (OWN-005)', live, async () => {
  const f = await fixture();
  try {
    const customer = await f.organizations.create(f.stranger.id, 'Customer company');
    const installations = new OrganizationInstallationStore(f.pool);
    const offer = await installations.offer(f.owner.id, f.app.id, { customerOrganizationId: customer.id }, f.owner.actor);
    const installationId = (offer as { installation: { id: string } }).installation.id;
    const move = await f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor);
    await f.moves.decide(f.buyer.id, move.move.id, { decision: 'accept' }, f.buyer.actor);
    await new Promise(resolve => setTimeout(resolve, 1100));
    await new ApplicationMoveScheduler(f.moves).runOnce();
    const revision = (await f.pool.query<{ revision: string }>('SELECT revision::text FROM organization_installations WHERE id=$1', [installationId])).rows[0]!.revision;
    await assert.rejects(installations.end(f.owner.id, installationId, { expectedRevision: revision }, f.owner.actor), fails(404, 'installation_not_found'));
    const ended = await installations.end(f.buyer.id, installationId, { expectedRevision: revision }, f.buyer.actor);
    assert.equal(ended.installation.state, 'withdrawn');

    await f.pool.query("UPDATE applications SET trust_class='external' WHERE id=$1", [f.app.id]);
    await assert.rejects(f.moves.start(f.buyer.id, f.app.id, { organizationId: f.from.id }, f.buyer.actor), fails(409, 'outside_app_cannot_move'));
    assert.equal((await f.moves.forApplication(f.buyer.id, f.app.id, f.buyer.actor)).whyNot, 'outside_app');
  } finally { await f.close(); }
});

test('a suspended or frozen company on either side stops every step, and a due move never completes (OWN-005)', live, async () => {
  const f = await fixture();
  const status = (org: string, value: string) => f.pool.query('UPDATE organizations SET status=$2 WHERE id=$1', [org, value]);
  try {
    // The company the app leaves is suspended: nobody manages its app, so nothing starts.
    await status(f.from.id, 'suspended');
    await assert.rejects(f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor), fails(404, 'application_not_found'));
    // The destination is suspended: nothing starts either.
    await status(f.from.id, 'active'); await status(f.to.id, 'suspended');
    await assert.rejects(f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor), fails(404, 'organization_not_found'));
    await status(f.to.id, 'active');
    await status(f.from.id, 'active');
    const started = await f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor);
    // The receiving company is suspended: its roles count for nothing, and cancelling is refused too.
    await status(f.to.id, 'suspended');
    await assert.rejects(f.moves.decide(f.buyer.id, started.move.id, { decision: 'accept' }, f.buyer.actor), fails(404, 'application_move_not_found'));
    await assert.rejects(f.moves.decide(f.owner.id, started.move.id, { decision: 'cancel' }, f.owner.actor), fails(409, 'organization_inactive'));
    await status(f.to.id, 'active');
    await f.moves.decide(f.buyer.id, started.move.id, { decision: 'accept' }, f.buyer.actor);
    // Everyone agreed, then the old company is frozen during the waiting time: the move ends, the app stays.
    await status(f.from.id, 'suspended');
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(await new ApplicationMoveScheduler(f.moves).runOnce(), 1);
    assert.equal((await f.pool.query('SELECT status FROM application_moves WHERE id=$1', [started.move.id])).rows[0].status, 'stopped');
    assert.equal((await f.read(f.app.id)).owner_organization_id, f.from.id);
  } finally { await f.close(); }
});

test('switched off, nothing starts and nobody agrees or accepts, but a move can still be cancelled (OWN-005)', live, async () => {
  const f = await fixture();
  try {
    const started = await f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor);
    const off = new ApplicationMoveStore(f.pool, { enabled: false });
    const state = await off.forApplication(f.owner.id, f.app.id, f.owner.actor);
    assert.equal(state.canStart, false);
    await assert.rejects(off.decide(f.buyer.id, started.move.id, { decision: 'accept' }, f.buyer.actor), fails(409, 'application_moves_off'));
    assert.equal((await off.decide(f.owner.id, started.move.id, { decision: 'cancel' }, f.owner.actor)).move.status, 'cancelled');
    await assert.rejects(off.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor), fails(409, 'application_moves_off'));
    assert.equal((await off.forApplication(f.owner.id, f.app.id, f.owner.actor)).whyNot, 'switched_off');
  } finally { await f.close(); }
});

test('people are named only as they chose to appear in that company, never by their sign-in name (OWN-005, NAM-001)', live, async () => {
  const f = await fixture();
  try {
    await f.pool.query("INSERT INTO person_names(person_id,name) VALUES($1,'Sign-in Member'),($2,'Sign-in Admin'),($3,'Sign-in Owner')", [f.member.id, f.administrator.id, f.owner.id]);
    await f.pool.query("INSERT INTO organization_member_names(organization_id,person_id,name) VALUES($1,$2,'Ama at Old company'),($3,$4,'Ama at New company')",
      [f.from.id, f.administrator.id, f.to.id, f.owner.id]);
    const state = await f.moves.forApplication(f.owner.id, f.app.id, f.owner.actor);
    const names = Object.fromEntries(state.choices.people.map(p => [p.personId, p.name]));
    assert.equal(names[f.member.id], null, 'a member who chose no name stays unnamed');
    assert.equal(names[f.administrator.id], 'Ama at Old company');
    const started = await f.moves.start(f.owner.id, f.app.id, { organizationId: f.to.id }, f.owner.actor);
    assert.equal(started.move.requestedByName, 'Ama at New company', 'the receiving company sees the name chosen there');
    assert.doesNotMatch(JSON.stringify(await f.moves.forOrganization(f.buyer.id, f.to.id, f.buyer.actor)), /Sign-in/);
  } finally { await f.close(); }
});
