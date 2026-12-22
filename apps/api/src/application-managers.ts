import type { PoolClient } from 'pg';

/** ORG-APP-001. Who may manage an application as its owner:
 * - a personal app (no organization): the person who registered it;
 * - an organization's app: that organization's active owners and administrators,
 *   while the organization is active. The registering person has no standing of
 *   their own once the app belongs to an organization.
 * Operator authority is separate and never comes from here. */
export interface ManagedApplication { owner_person_id: string; owner_organization_id?: string | null }

/** SQL for "person $param manages application alias". Use it to select rows;
 * then call lockApplicationManager on the chosen row before acting on it. */
export function managedApplicationPredicate(alias: string, param: string): string {
  return `((${alias}.owner_organization_id IS NULL AND ${alias}.owner_person_id=${param}) OR
    (${alias}.owner_organization_id IS NOT NULL AND EXISTS (SELECT 1 FROM organizations mo
      JOIN organization_memberships mm ON mm.organization_id=mo.id
      WHERE mo.id=${alias}.owner_organization_id AND mo.status='active' AND mm.person_id=${param}
        AND mm.status='active' AND mm.role IN ('owner','administrator'))))`;
}

/** Hold the authority for the rest of the transaction. Callers lock the
 * application row first; organization writers lock the organization row first
 * and never lock applications, so this order cannot deadlock with them. */
export async function lockApplicationManager(db: PoolClient, app: ManagedApplication, actor: string): Promise<boolean> {
  const person = actor.toLowerCase();
  if (!app.owner_organization_id) return app.owner_person_id === person;
  const organization = await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR SHARE', [app.owner_organization_id]);
  if (organization.rows[0]?.status !== 'active') return false;
  const membership = await db.query(`SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2
    AND status='active' AND role IN ('owner','administrator') FOR SHARE`, [app.owner_organization_id, person]);
  return membership.rowCount === 1;
}
