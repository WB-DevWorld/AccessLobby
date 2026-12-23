import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { OperatorError } from './operators.js';

export const accountExportContract = 'accesslobby.account-export.v0.1' as const;
export const accountExportFilename = 'accesslobby-my-data.json';
/** Each list is bounded so one download stays small; `truncated` says when more exist. */
export const accountExportListLimit = 1000;

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const iso = (value: Date | null | undefined) => value ? value.toISOString() : null;

/**
 * "Download my data": everything this identity service holds about the signed-in
 * person, as one JSON file. Name, email, password and two-step sign-in live in
 * the sign-in service and are managed there; connected apps hold their own data.
 * Only the person's own first-party browser session can read it. Session
 * identifiers, receipt hashes, tokens and other people's IDs are never included.
 */
export class AccountExportStore extends AccountSessionsStore {
  constructor(private readonly exportPool: Pool) { super(exportPool); }

  async export(personId: string, actor: AuthenticatedSubject) {
    const db = await this.exportPool.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await this.person(db, personId, actor, 'share');
      const limit = accountExportListLimit + 1;
      const person = (await db.query<{ id: string; status: string; created_at: Date }>(
        'SELECT id,status,created_at FROM persons WHERE id=$1', [personId])).rows[0]!;
      const links = await db.query<{ issuer: string; subject: string; created_at: Date }>(
        'SELECT issuer,subject,created_at FROM iam_subject_links WHERE person_id=$1 ORDER BY created_at,issuer LIMIT $2', [personId, limit]);
      const memberships = await db.query<{ organization_id: string; name: string; role: string; status: string; joined_at: Date; ended_at: Date | null }>(
        // MEM-001: the current row and every earlier term the person rejoined after.
        `SELECT m.organization_id,o.name,m.role,m.status,m.joined_at,m.ended_at FROM (
            SELECT organization_id,role,status,joined_at,ended_at FROM organization_memberships WHERE person_id=$1
            UNION ALL SELECT organization_id,role,status,joined_at,ended_at FROM organization_membership_terms WHERE person_id=$1) m
          JOIN organizations o ON o.id=m.organization_id ORDER BY m.joined_at,m.organization_id LIMIT $2`, [personId, limit]);
      const units = await db.query<{ organization_id: string; organization_name: string; kind: string; name: string; is_lead: boolean; started_at: Date; ended_at: Date | null }>(
        // UNIT-001: branches, departments and teams the person is or was in.
        `SELECT m.organization_id,o.name AS organization_name,u.kind,u.name,m.is_lead,m.started_at,m.ended_at FROM organization_unit_members m
          JOIN organization_units u ON u.id=m.unit_id JOIN organizations o ON o.id=m.organization_id
          WHERE m.person_id=$1 ORDER BY m.started_at,m.id LIMIT $2`, [personId, limit]);
      const invitations = await db.query<{ id: string; organization_id: string; name: string; role: string; status: string; created_at: Date; expires_at: Date; decided_at: Date | null; email: string | null }>(
        // INV-001: also invitations sent to the verified address of this sign-in, or answered by this person.
        `SELECT i.id,i.organization_id,o.name,i.role,i.status,i.created_at,i.expires_at,i.decided_at,i.email FROM (
            SELECT id,organization_id,role,status,created_at,expires_at,decided_at,NULL::text AS email FROM organization_invitations WHERE invited_person_id=$1
            UNION ALL SELECT id,organization_id,role,status,created_at,expires_at,decided_at,email FROM organization_email_invitations
              WHERE answered_by=$1 OR (answered_by IS NULL AND email=$3::text)) i
          JOIN organizations o ON o.id=i.organization_id ORDER BY i.created_at,i.id LIMIT $2`, [personId, limit, actor.verifiedEmail ?? null]);
      // INV-002: names this person gave on invitations they sent, and invitations they reported.
      const names = await db.query<{ inviter_name: string }>(`SELECT DISTINCT inviter_name FROM (
          SELECT inviter_name FROM organization_invitations WHERE invited_by=$1
          UNION ALL SELECT inviter_name FROM organization_email_invitations WHERE invited_by=$1) n
        WHERE inviter_name IS NOT NULL ORDER BY inviter_name LIMIT $2`, [personId, limit]);
      const reports = await db.query<{ invitation_id: string; organization_id: string; reason: string; status: string; created_at: Date; closed_at: Date | null }>(
        `SELECT invitation_id,organization_id,reason,status,created_at,closed_at FROM organization_invitation_reports
          WHERE reporter_person_id=$1 ORDER BY created_at,id LIMIT $2`, [personId, limit]);
      // ORG-002: organizations that list the verified address of this sign-in as a contact.
      const contacts = await db.query<{ organization_id: string; kind: string; name: string | null; email: string; updated_at: Date }>(
        `SELECT organization_id,kind,name,email,updated_at FROM organization_contacts WHERE email=$1::text ORDER BY organization_id,kind LIMIT $2`,
        [actor.verifiedEmail ?? null, limit]);
      const connections = await db.query<{ client_id: string; name: string | null; first_connected_at: Date; last_signed_in_at: Date; disconnected_at: Date | null }>(
        `SELECT c.client_id,a.name,c.first_connected_at,c.last_signed_in_at,c.disconnected_at FROM person_application_connections c
          LEFT JOIN applications a ON a.client_id=c.client_id WHERE c.person_id=$1 ORDER BY c.first_connected_at,c.client_id LIMIT $2`, [personId, limit]);
      const favourites = await db.query<{ application_id: string; name: string; added_at: Date }>(
        `SELECT f.application_id,a.name,f.added_at FROM person_favourite_applications f
          JOIN applications a ON a.id=f.application_id WHERE f.person_id=$1 ORDER BY f.added_at,f.application_id LIMIT $2`, [personId, limit]);
      const grants = await db.query<{ application_id: string; name: string; status: string; granted_at: Date; expires_at: Date | null; revoked_at: Date | null }>(
        `SELECT g.application_id,a.name,g.status,g.granted_at,g.expires_at,g.revoked_at FROM application_grants g
          JOIN applications a ON a.id=g.application_id WHERE g.person_id=$1 ORDER BY g.granted_at,g.application_id LIMIT $2`, [personId, limit]);
      const members = await db.query<{ application_id: string; name: string; first_entered_at: Date }>(
        `SELECT m.application_id,a.name,m.first_entered_at FROM application_members m
          JOIN applications a ON a.id=m.application_id WHERE m.person_id=$1 ORDER BY m.first_entered_at,m.application_id LIMIT $2`, [personId, limit]);
      const owned = await db.query<{ id: string; client_id: string; name: string; status: string; redirect_uri: string; logout_uri: string; created_at: Date }>(
        `SELECT id,client_id,name,status,redirect_uri,logout_uri,created_at FROM applications
          WHERE owner_person_id=$1 ORDER BY created_at,id LIMIT $2`, [personId, limit]);
      const sessions = await db.query<{ client_id: string; created_at: Date; expires_at: Date }>(
        `SELECT client_id,created_at,expires_at FROM peer_session_receipts
          WHERE person_id=$1 AND expires_at>clock_timestamp() ORDER BY created_at,client_id LIMIT $2`, [personId, limit]);
      const events = await db.query<{ action: string; client_id: string; receipt_count: number; occurred_at: Date }>(
        `SELECT action,client_id,receipt_count,occurred_at FROM account_security_events
          WHERE person_id=$1 ORDER BY occurred_at DESC,id DESC LIMIT $2`, [personId, limit]);
      const choices = await db.query<{ client_id: string; organization_id: string | null; name: string | null; chosen_at: Date }>(
        `SELECT c.client_id,c.organization_id,o.name,c.chosen_at FROM person_application_organization_choices c
          LEFT JOIN organizations o ON o.id=c.organization_id WHERE c.person_id=$1 ORDER BY c.chosen_at,c.client_id,c.version LIMIT $2`, [personId, limit]);
      const roles = await db.query<{ role: string; granted_at: Date; expires_at: Date | null; revoked_at: Date | null }>(
        'SELECT role,granted_at,expires_at,revoked_at FROM platform_operator_roles WHERE person_id=$1 ORDER BY granted_at,role LIMIT $2', [personId, limit]);
      // REC-001: that a key exists or was asked for, never the key, its hash or an address.
      const recoveryKeys = await db.query<{ status: string; created_at: Date; ended_at: Date | null }>(
        'SELECT status,created_at,ended_at FROM account_recovery_keys WHERE person_id=$1 ORDER BY created_at,id LIMIT $2', [personId, limit]);
      const recoveryRequests = await db.query<{ id: string; status: string; requested_at: Date; closed_at: Date | null }>(
        'SELECT id,status,requested_at,closed_at FROM account_recovery_requests WHERE person_id=$1 ORDER BY requested_at,id LIMIT $2', [personId, limit]);
      const machines = await db.query<{ id: string; kind: string; name: string; purpose: string; status: string; organization_id: string | null;
        created: boolean; responsible: boolean; created_at: Date; expires_at: Date }>(
        `SELECT id,kind,name,purpose,status,owner_organization_id AS organization_id,created_by=$1 AS created,responsible_person_id=$1 AS responsible,created_at,expires_at
          FROM machine_identities WHERE created_by=$1 OR responsible_person_id=$1 ORDER BY created_at,id LIMIT $2`, [personId, limit]);
      await this.person(db, personId, actor, 'share');
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
      const list = <T, R>(rows: T[], map: (row: T) => R) => rows.slice(0, accountExportListLimit).map(map);
      const truncated = [links, memberships, units, invitations, names, reports, contacts, connections, favourites, grants, members, owned, sessions, events, roles, recoveryKeys, recoveryRequests, choices, machines]
        .some(result => result.rows.length > accountExportListLimit);
      return {
        contract: accountExportContract,
        exportedAt: new Date().toISOString(),
        truncated,
        about: 'Everything AccessLobby holds about you. Your name, email address, password and two-step sign-in are kept by the AccessLobby sign-in service: see them in your sign-in settings. Each connected app keeps its own data; ask that app for it.',
        person: { id: person.id, status: person.status, createdAt: iso(person.created_at) },
        signInLinks: list(links.rows, row => ({ issuer: row.issuer, subject: row.subject, linkedAt: iso(row.created_at) })),
        organizations: list(memberships.rows, row => ({ organizationId: row.organization_id, name: row.name, role: row.role,
          status: row.status, joinedAt: iso(row.joined_at), endedAt: iso(row.ended_at) })),
        organizationUnits: list(units.rows, row => ({ organizationId: row.organization_id, organizationName: row.organization_name,
          kind: row.kind, name: row.name, lead: row.is_lead, startedAt: iso(row.started_at), endedAt: iso(row.ended_at) })),
        invitationsReceived: list(invitations.rows, row => ({ invitationId: row.id, organizationId: row.organization_id,
          organizationName: row.name, role: row.role, status: row.status, createdAt: iso(row.created_at),
          expiresAt: iso(row.expires_at), decidedAt: iso(row.decided_at), ...(row.email ? { sentToEmail: row.email } : {}) })),
        namesGivenOnInvitations: list(names.rows, row => row.inviter_name),
        invitationsReported: list(reports.rows, row => ({ invitationId: row.invitation_id, organizationId: row.organization_id,
          reason: row.reason, status: row.status, reportedAt: iso(row.created_at), closedAt: iso(row.closed_at) })),
        organizationsListingYouAsContact: list(contacts.rows, row => ({ organizationId: row.organization_id, contactFor: row.kind, name: row.name,
          email: row.email, updatedAt: iso(row.updated_at) })),
        connectedApps: list(connections.rows, row => ({ clientId: row.client_id, name: row.name,
          firstConnectedAt: iso(row.first_connected_at), lastSignedInAt: iso(row.last_signed_in_at), disconnectedAt: iso(row.disconnected_at) })),
        favouriteApps: list(favourites.rows, row => ({ applicationId: row.application_id, applicationName: row.name, addedAt: iso(row.added_at) })),
        appEntryGrants: list(grants.rows, row => ({ applicationId: row.application_id, applicationName: row.name, status: row.status,
          grantedAt: iso(row.granted_at), expiresAt: iso(row.expires_at), revokedAt: iso(row.revoked_at) })),
        appsJoined: list(members.rows, row => ({ applicationId: row.application_id, applicationName: row.name, firstEnteredAt: iso(row.first_entered_at) })),
        appsYouRegistered: list(owned.rows, row => ({ applicationId: row.id, clientId: row.client_id, name: row.name, status: row.status,
          callbackUrl: row.redirect_uri, logoutReturnUrl: row.logout_uri, createdAt: iso(row.created_at) })),
        currentAppSessions: list(sessions.rows, row => ({ clientId: row.client_id, startedAt: iso(row.created_at), expiresAt: iso(row.expires_at) })),
        securityHistory: list(events.rows, row => ({ action: row.action, clientId: row.client_id, sessionsEnded: row.receipt_count, occurredAt: iso(row.occurred_at) })),
        organizationChoicesForApps: list(choices.rows, row => ({ clientId: row.client_id, organizationId: row.organization_id,
          organizationName: row.name, chosenAt: iso(row.chosen_at) })),
        recoveryKeys: list(recoveryKeys.rows, row => ({ status: row.status, createdAt: iso(row.created_at), endedAt: iso(row.ended_at) })),
        recoveryRequests: list(recoveryRequests.rows, row => ({ requestId: row.id, status: row.status, requestedAt: iso(row.requested_at), closedAt: iso(row.closed_at) })),
        operatorRoles: list(roles.rows, row => ({ role: row.role, grantedAt: iso(row.granted_at), expiresAt: iso(row.expires_at), revokedAt: iso(row.revoked_at) })),
        servicesAndAgents: list(machines.rows, row => ({ id: row.id, kind: row.kind, name: row.name, purpose: row.purpose, status: row.status,
          organizationId: row.organization_id, youRegisteredIt: row.created, youAreResponsible: row.responsible,
          createdAt: iso(row.created_at), expiresAt: iso(row.expires_at) })),
      };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
