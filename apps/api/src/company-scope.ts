import type { PoolClient } from 'pg';

/**
 * SEC-008 (migration 089). Inside this transaction the database shows only one
 * organization's members, names, contacts, invitations, units and history,
 * whatever a query asks for. It adds to the checks in the code and replaces none.
 */
export async function limitToOrganization(db: PoolClient, organizationId: string): Promise<void> {
  await db.query("SELECT set_config('accesslobby.organization_id',$1,true)", [organizationId]);
}

/** For the rare count that must see every organization, such as one person's daily limit. */
export async function acrossOrganizations<T>(db: PoolClient, organizationId: string, read: () => Promise<T>): Promise<T> {
  await db.query("SELECT set_config('accesslobby.organization_id','',true)");
  // After a failed read the transaction is over anyway, and with it the setting.
  const result = await read();
  await limitToOrganization(db, organizationId);
  return result;
}
