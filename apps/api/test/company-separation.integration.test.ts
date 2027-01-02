import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase, testRuntimeRole } from './isolated-database.js';
import { acrossOrganizations, limitToOrganization } from '../src/company-scope.js';
import { OrganizationStore } from '../src/organizations.js';

test('SEC-008: inside one organization a wrong query shows and changes nothing of another', { skip: !testRuntimeRole && 'the schema owner is not limited; run with TEST_RUNTIME_ROLE=1' }, async () => {
  const f = await openIsolatedDatabase(); try {
    const [ama, kofi] = [randomUUID(), randomUUID()];
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [ama, kofi]);
    const organizations = new OrganizationStore(f.pool);
    const first = await organizations.create(ama, 'First company'), second = await organizations.create(kofi, 'Second company');
    await f.pool.query("INSERT INTO organization_contacts(organization_id,kind,email,updated_by) VALUES($1,'billing','a@example.test',$3),($2,'billing','b@example.test',$4)", [first.id, second.id, ama, kofi]);
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      // Deliberately wrong: neither query names the organization.
      const people = async () => (await db.query('SELECT person_id FROM organization_memberships ORDER BY person_id')).rows.map(row => row.person_id);
      assert.equal((await people()).length, 2);
      await limitToOrganization(db, first.id);
      assert.deepEqual(await people(), [ama]);
      assert.deepEqual((await db.query('SELECT email FROM organization_contacts')).rows, [{ email: 'a@example.test' }]);
      assert.equal((await db.query("UPDATE organization_contacts SET email='x@example.test' WHERE organization_id=$1", [second.id])).rowCount, 0);
      assert.equal((await acrossOrganizations(db, first.id, people)).length, 2);
      assert.deepEqual(await people(), [ama], 'the limit is back after the one wider read');
      await db.query('SAVEPOINT wrong');
      await assert.rejects(db.query("INSERT INTO organization_contacts(organization_id,kind,email,updated_by) VALUES($1,'security','x@example.test',$2)", [second.id, ama]), /row-level security/);
      await db.query('ROLLBACK TO wrong');
      await db.query('COMMIT');
      // The limit ends with the transaction, so the next user of this connection starts without it.
      assert.equal((await people()).length, 2);
    } finally { db.release(); }
  } finally { await f.close(); }
});

test('SEC-010: every table that names an organization has the rule, or a reason not to', async () => {
  const f = await openIsolatedDatabase(); try {
    // Add a new table to a migration that gives it the rule. Only a table that several companies or the public must read belongs here.
    const without: Record<string, string> = {
      organization_directory_entries: 'the public directory',
      organization_invitation_reports: 'written by the person invited and read by operators, never by the company',
      company_checks: 'reviewers compare companies', organization_sharing_decisions: 'read for the app of another company',
      external_companies: 'made by operators for outside apps', external_space_applications: 'made by operators for outside apps',
      verification_results: 'written by the checking service for a person or an organization',
      sharing_deletions: 'about people of other companies', organization_stop_deletions: 'about people of other companies',
      member_stop_deletions: 'about people of other companies', person_application_organization_choices: "a person's own choice",
    };
    const tables = (await f.pool.query<{ name: string; walled: boolean }>(`SELECT c.relname AS name,c.relrowsecurity AND EXISTS (SELECT 1 FROM pg_policy p
        WHERE p.polrelid=c.oid AND p.polname='one_organization_at_a_time') AS walled FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
      WHERE c.relnamespace=current_schema()::regnamespace AND c.relkind='r' AND a.attname='organization_id' AND NOT a.attisdropped ORDER BY 1`)).rows;
    assert.deepEqual(tables.filter(row => !row.walled).map(row => row.name), Object.keys(without).sort());
  } finally { await f.close(); }
});
