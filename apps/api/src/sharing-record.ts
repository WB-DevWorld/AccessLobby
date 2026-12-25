import type { Pool } from 'pg';
import { AccountSessionsStore } from './account-sessions.js';
import type { AuthenticatedSubject } from './auth.js';
import { OperatorError } from './operators.js';
import { personAgentAccess, type PersonAgentAccess } from './person-agents.js';

export const sharingRecordContract = 'accesslobby.sharing-record.v0.1' as const;
const appLimit = 100;
/** The newest entries shown for one app; the data download has them all. */
const entryLimit = 20;

interface Row {
  client_id: string; name: string | null; first_connected_at: Date; last_signed_in_at: Date; disconnected_at: Date | null;
  choices: { version: number; organizationName: string | null; none: boolean; chosenAt: string }[];
  agents: { id: string; agentId: string; agentName: string; access: PersonAgentAccess; allowedAt: string; expiresAt: string; endedAt: string | null }[];
}

/**
 * CNS-006. What a person agreed to share with the apps they use today: when
 * each app was first used and disconnected, every choice of organization and
 * every permission given to an AI agent, with its date. Read from the records
 * those choices already make; this keeps nothing of its own.
 */
export class SharingRecordStore extends AccountSessionsStore {
  constructor(private readonly recordPool: Pool) { super(recordPool); }

  async record(personId: string, actor: AuthenticatedSubject) {
    const db = await this.recordPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await this.person(db, personId, actor, 'share');
      const rows = (await db.query<Row>(`SELECT c.client_id,a.name,c.first_connected_at,c.last_signed_in_at,c.disconnected_at,
          coalesce((SELECT json_agg(json_build_object('version',h.version,'organizationName',o.name,'none',h.organization_id IS NULL,'chosenAt',h.chosen_at) ORDER BY h.version DESC)
            FROM (SELECT * FROM person_application_organization_choices WHERE person_id=c.person_id AND client_id=c.client_id ORDER BY version DESC LIMIT $3) h
            LEFT JOIN organizations o ON o.id=h.organization_id),'[]') AS choices,
          coalesce((SELECT json_agg(json_build_object('id',d.id,'agentId',m.id,'agentName',m.name,'access',${personAgentAccess},'allowedAt',d.allowed_at,'expiresAt',d.expires_at,'endedAt',d.ended_at) ORDER BY d.allowed_at DESC,d.id)
            FROM (SELECT * FROM person_agent_permissions WHERE person_id=c.person_id AND application_id=a.id ORDER BY allowed_at DESC,id LIMIT $3) d
            JOIN machine_identities m ON m.id=d.machine_identity_id),'[]') AS agents
        FROM person_application_connections c LEFT JOIN applications a ON a.client_id=c.client_id
        WHERE c.person_id=$1 ORDER BY (c.disconnected_at IS NULL) DESC,c.last_signed_in_at DESC,c.client_id LIMIT $2`, [personId, appLimit + 1, entryLimit])).rows;
      await this.person(db, personId, actor, 'share');
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) throw new OperatorError(401, 'account_session_unauthorized');
      const iso = (value: string) => new Date(value).toISOString();
      return { contract: sharingRecordContract, truncated: rows.length > appLimit, apps: rows.slice(0, appLimit).map(row => ({
        clientId: row.client_id, name: row.name, firstConnectedAt: row.first_connected_at.toISOString(), lastSignedInAt: row.last_signed_in_at.toISOString(),
        disconnectedAt: row.disconnected_at?.toISOString() ?? null,
        organizationChoices: row.choices.map(item => ({ organizationName: item.organizationName, none: item.none, chosenAt: iso(item.chosenAt) })),
        agentPermissions: row.agents.map(item => ({ ...item, allowedAt: iso(item.allowedAt), expiresAt: iso(item.expiresAt), endedAt: item.endedAt && iso(item.endedAt) })) })) };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
