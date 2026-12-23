import { randomUUID } from 'node:crypto';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationStore } from '../src/applications.js';
import { OrganizationStore } from '../src/organizations.js';
import { OrganizationInstallationStore } from '../src/organization-installations.js';
import { OrganizationAssignmentStore, effectiveReasons, type Capability } from '../src/organization-assignments.js';

/** A publisher app installed for two companies that both employ James (ASSIGN-001, ACCESS-001). */
export async function companyAccessFixture() {
  const db = await openIsolatedDatabase();
  const apps = new ApplicationStore(db.pool, ['accesslobby-web']);
  const organizations = new OrganizationStore(db.pool);
  const installations = new OrganizationInstallationStore(db.pool);
  const assignments = new OrganizationAssignmentStore(db.pool);
  const people = Array.from({ length: 4 }, () => randomUUID());
  const [publisherOwner, aOwner, james, bOwner] = people as [string, string, string, string];
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [people]);
  const publisher = await organizations.create(publisherOwner, 'Publisher');
  const companyA = await organizations.create(aOwner, 'Company A');
  const companyB = await organizations.create(bOwner, 'Company B');
  // James works for both companies.
  await db.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
    VALUES($1,$3,'member','active'),($2,$3,'member','active')`, [companyA.id, companyB.id, james]);
  const clientId = `assign-${randomUUID().slice(0, 8)}`;
  const app = await apps.request(publisherOwner, { clientId, name: 'Studio', redirectUri: `https://${clientId}.example.test/callback`,
    logoutUri: `https://${clientId}.example.test/`, visibility: 'hidden', admission: 'grant_required', organizationId: publisher.id });
  await db.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
  const install = async (owner: string, orgId: string, workspace: string) => {
    const offered = (await installations.offer(publisherOwner, app.id, { customerOrganizationId: orgId })).installation;
    return (await installations.decide(owner, offered.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: workspace })).installation;
  };
  const a = await install(aOwner, companyA.id, 'workspace/a'), b = await install(bOwner, companyB.id, 'workspace/b');
  const termOf = async (installationId: string, owner: string) => (await installations.currentTerm(owner, installationId, james)).termId;
  const revisionOf = async (installationId: string, owner: string) => (await assignments.list(owner, installationId)).authorityRevision;
  const reasons = async (installationId: string, termId: string, capability: Capability) => {
    const client = await db.pool.connect();
    try { return await effectiveReasons(client, installationId, termId, capability); } finally { client.release(); }
  };
  return { ...db, apps, organizations, installations, assignments, publisherOwner, aOwner, james, bOwner, publisher, companyA, companyB, app,
    a, b, termOf, revisionOf, reasons };
}
