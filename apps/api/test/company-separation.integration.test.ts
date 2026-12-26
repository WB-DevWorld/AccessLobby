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
