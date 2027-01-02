import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { personAgentAccess } from './person-agents.js';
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
      // NAM-001: the name this person shows to each organization.
      const memberNames = await db.query<{ organization_id: string; organization_name: string; name: string; updated_at: Date }>(
        `SELECT n.organization_id,o.name AS organization_name,n.name,n.updated_at FROM organization_member_names n
          JOIN organizations o ON o.id=n.organization_id WHERE n.person_id=$1 ORDER BY n.organization_id LIMIT $2`, [personId, limit]);
      // PPL-001: that an operator can find this account by its address, and since when. The fingerprint itself says nothing to a person.
      const emailLookup = (await db.query<{ updated_at: Date }>('SELECT updated_at FROM person_email_lookups WHERE person_id=$1', [personId])).rows[0];
      // NOTE-002: the address kept while the person wants emails about requests for their apps.
      const requestEmails = (await db.query<{ email: string; chosen_at: Date; sent_at: Date | null }>('SELECT email,chosen_at,sent_at FROM application_request_emails WHERE person_id=$1', [personId])).rows[0];
      // OWN-007: the address kept while the person owns an organization, and the last reminder for each.
      const ownerEmails = (await db.query<{ email: string; kept_since: Date }>('SELECT email,kept_since FROM organization_owner_addresses WHERE person_id=$1', [personId])).rows[0];
      const ownerReminders = (await db.query<{ organization_id: string; sent_at: Date }>('SELECT organization_id,sent_at FROM organization_owner_reminders WHERE person_id=$1 ORDER BY sent_at,organization_id', [personId])).rows;
      // NAM-002: the copy of the account's name that operators and app managers may see.
      const accountName = (await db.query<{ name: string; updated_at: Date }>('SELECT name,updated_at FROM person_names WHERE person_id=$1', [personId])).rows[0];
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
      const entryRequests = await db.query<{ application_id: string; app_name: string; name: string | null; requested_at: Date; declined_at: Date | null }>(
        `SELECT r.application_id,a.name AS app_name,r.name,r.requested_at,r.declined_at FROM application_entry_requests r
          JOIN applications a ON a.id=r.application_id WHERE r.person_id=$1 ORDER BY r.requested_at,r.application_id LIMIT $2`, [personId, limit]);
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
      // MRG-001: merges this account was part of. The other account is not named: it may belong to a mistake.
      const merges = await db.query<{ id: string; status: string; closing: boolean | null; created_at: Date; confirmed_at: Date | null; merged_at: Date | null; ended_at: Date | null }>(
        `SELECT id,status,closing_person_id=$1 AS closing,created_at,confirmed_at,merged_at,ended_at FROM account_merges
          WHERE first_person_id=$1 OR second_person_id=$1 ORDER BY created_at,id LIMIT $2`, [personId, limit]);
      // Company access (038, 051-053): own records only; other people appear by role, never by id.
      const ownerRequests = await db.query<{ id: string; organization_id: string; organization_name: string; status: string; requested_at: Date; closed_at: Date | null; asked: boolean }>(
        `SELECT r.id,r.organization_id,o.name AS organization_name,r.status,r.requested_at,r.closed_at,r.asked_by=$1 AS asked FROM organization_owner_requests r
          JOIN organizations o ON o.id=r.organization_id WHERE r.asked_by=$1 OR r.earlier_owners @> ARRAY[$1::uuid] ORDER BY r.requested_at,r.id LIMIT $2`, [personId, limit]);
      const terms = 'SELECT id FROM organization_membership_periods WHERE person_id=$1';
      const appName = `JOIN organization_installations i ON i.id=r.installation_id JOIN applications a ON a.id=i.application_id
          JOIN organizations o ON o.id=r.organization_id`;
      const accessRequests = await db.query<{ id: string; organization_id: string; organization_name: string; app_name: string; capability: string;
        reason: string; requested_days: number; state: string; requested_at: Date; expires_at: Date; decided_at: Date | null; decision_note: string | null }>(
        `SELECT r.id,r.organization_id,o.name AS organization_name,a.name AS app_name,r.capability,r.reason,r.requested_days,r.state,
          r.requested_at,r.expires_at,r.decided_at,r.decision_note FROM organization_access_requests r ${appName}
          WHERE r.term_id IN (${terms}) ORDER BY r.requested_at,r.id LIMIT $2`, [personId, limit]);
      const jobs = await db.query<{ organization_id: string; organization_name: string; job: string; started_at: Date; ended_at: Date | null; end_reason: string | null }>(
        `SELECT r.organization_id,o.name AS organization_name,r.job,r.started_at,r.ended_at,r.end_reason FROM organization_member_jobs r
          JOIN organizations o ON o.id=r.organization_id WHERE r.term_id IN (${terms}) ORDER BY r.started_at,r.id LIMIT $2`, [personId, limit]);
      const participation = await db.query<{ organization_id: string; organization_name: string; kind: string; supplier_name: string | null;
        ends_at: Date; set_at: Date; ended_at: Date | null; end_reason: string | null }>(
        `SELECT r.organization_id,o.name AS organization_name,r.kind,r.supplier_name,r.ends_at,r.set_at,r.ended_at,r.end_reason
          FROM organization_external_participants r JOIN organizations o ON o.id=r.organization_id
          WHERE r.term_id IN (${terms}) ORDER BY r.set_at,r.id LIMIT $2`, [personId, limit]);
      const delegations = await db.query<{ id: string; direction: string; organization_id: string; organization_name: string; app_name: string;
        capability: string; starts_at: Date; ends_at: Date; note: string | null; ended_at: Date | null; end_reason: string | null }>(
        `SELECT r.id,CASE WHEN r.delegator_term_id IN (${terms}) THEN 'lent' ELSE 'received' END AS direction,r.organization_id,
          o.name AS organization_name,a.name AS app_name,r.capability,r.starts_at,r.ends_at,r.note,r.ended_at,r.end_reason
          FROM organization_delegations r ${appName}
          WHERE r.delegator_term_id IN (${terms}) OR r.delegate_term_id IN (${terms}) ORDER BY r.created_at,r.id LIMIT $2`, [personId, limit]);
      const machines = await db.query<{ id: string; kind: string; name: string; purpose: string; status: string; organization_id: string | null;
        created: boolean; responsible: boolean; created_at: Date; expires_at: Date }>(
        `SELECT id,kind,name,purpose,status,owner_organization_id AS organization_id,created_by=$1 AS created,responsible_person_id=$1 AS responsible,created_at,expires_at
          FROM machine_identities WHERE created_by=$1 OR responsible_person_id=$1 ORDER BY created_at,id LIMIT $2`, [personId, limit]);
      const agentPermissions = await db.query<{ id: string; agent: string; app: string; access: string; allowed_at: Date; expires_at: Date; ended_at: Date | null; end_reason: string | null }>(
        // MID-004: what the person let AI agents do for them.
        `SELECT d.id,m.name AS agent,a.name AS app,${personAgentAccess} AS access,d.allowed_at,d.expires_at,d.ended_at,d.end_reason FROM person_agent_permissions d
          JOIN machine_identities m ON m.id=d.machine_identity_id JOIN applications a ON a.id=d.application_id
          WHERE d.person_id=$1 ORDER BY d.allowed_at,d.id LIMIT $2`, [personId, limit]);
      const agentChanges = await db.query<{ id: string; agent: string; app: string; summary: string; requested_at: Date; answer: string | null; answered_at: Date | null; used_at: Date | null }>(
        // MID-005: each change an agent asked for, and the answer.
        `SELECT h.id,m.name AS agent,a.name AS app,h.summary,h.requested_at,h.answer,h.answered_at,h.used_at FROM agent_change_requests h JOIN person_agent_permissions d ON d.id=h.permission_id
          JOIN machine_identities m ON m.id=d.machine_identity_id JOIN applications a ON a.id=d.application_id WHERE d.person_id=$1 ORDER BY h.requested_at,h.id LIMIT $2`, [personId, limit]);
      const sharing = await db.query<{ app: string; company: string; purpose: string; choice: string; share_name: boolean; share_email: boolean; organization: string | null; wording: string;
        language: string; decided_at: Date; ask_again_at: Date | null }>(
        `SELECT a.name AS app,o.name AS company,r.purpose,d.choice,d.share_name,d.share_email,(SELECT w.name FROM organizations w WHERE w.id=d.share_organization_id) AS organization,d.wording,d.language,d.decided_at,d.ask_again_at FROM sharing_decisions d
          JOIN sharing_requests r ON r.id=d.request_id JOIN applications a ON a.id=d.application_id JOIN organizations o ON o.id=r.owner_organization_id
          WHERE d.person_id=$1 ORDER BY d.decided_at,d.application_id,d.purpose_code,d.version LIMIT $2`, [personId, limit]);
      const identityChecks = await db.query<{ outcome: string; decided_at: Date; evidence_reference: string; case_reference: string }>(
        // VER-001: what ZeroTrust Verify sent about this person. The evidence itself stays there.
        'SELECT outcome,decided_at,evidence_reference,case_reference FROM verification_results WHERE person_id=$1 ORDER BY decided_at LIMIT $2', [personId, limit]);
      // LEG-003: every version of the terms this person accepted.
      const acceptedTerms = await db.query<{ version: string; terms_url: string; privacy_url: string; accepted_at: Date }>(
        `SELECT a.version,v.terms_url,v.privacy_url,a.accepted_at FROM person_terms_acceptances a JOIN terms_versions v ON v.version=a.version
          WHERE a.person_id=$1 ORDER BY a.accepted_at,a.version LIMIT $2`, [personId, limit]);
      await this.person(db, personId, actor, 'share');
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
      const list = <T, R>(rows: T[], map: (row: T) => R) => rows.slice(0, accountExportListLimit).map(map);
      const truncated = [links, memberships, units, invitations, names, memberNames, reports, contacts, connections, favourites, grants, entryRequests, members, owned, sessions, events, roles, recoveryKeys, recoveryRequests, merges, ownerRequests, choices, accessRequests, jobs, participation, delegations, machines, agentPermissions, agentChanges, sharing, identityChecks, acceptedTerms]
        .some(result => result.rows.length > accountExportListLimit);
      return {
        contract: accountExportContract,
        exportedAt: new Date().toISOString(),
        truncated,
        about: 'Everything AccessLobby holds about you. Your email address, password and two-step sign-in are kept by the AccessLobby sign-in service, and so is your name, of which AccessLobby keeps a copy to show: see them in your sign-in settings. Each connected app keeps its own data; ask that app for it.',
        person: { id: person.id, status: person.status, createdAt: iso(person.created_at) },
        signInLinks: list(links.rows, row => ({ issuer: row.issuer, subject: row.subject, linkedAt: iso(row.created_at) })),
        organizations: list(memberships.rows, row => ({ organizationId: row.organization_id, name: row.name, role: row.role,
          status: row.status, joinedAt: iso(row.joined_at), endedAt: iso(row.ended_at) })),
        organizationUnits: list(units.rows, row => ({ organizationId: row.organization_id, organizationName: row.organization_name,
          kind: row.kind, name: row.name, lead: row.is_lead, startedAt: iso(row.started_at), endedAt: iso(row.ended_at) })),
        invitationsReceived: list(invitations.rows, row => ({ invitationId: row.id, organizationId: row.organization_id,
          organizationName: row.name, role: row.role, status: row.status, createdAt: iso(row.created_at),
          expiresAt: iso(row.expires_at), decidedAt: iso(row.decided_at), ...(row.email ? { sentToEmail: row.email } : {}) })),
        nameShownToOperatorsAndAppManagers: accountName ? { name: accountName.name, copiedAt: iso(accountName.updated_at) } : null,
        findableByEmailSince: iso(emailLookup?.updated_at ?? null),
        emailsAboutAppRequests: requestEmails ? { address: requestEmails.email, since: iso(requestEmails.chosen_at), lastSentAt: iso(requestEmails.sent_at) } : null,
        emailsAboutOwnedOrganizations: ownerEmails ? { address: ownerEmails.email, since: iso(ownerEmails.kept_since),
          reminders: ownerReminders.map(item => ({ organizationId: item.organization_id, lastSentAt: iso(item.sent_at) })) } : null,
        namesGivenOnInvitations: list(names.rows, row => row.inviter_name),
        namesShownToOrganizations: list(memberNames.rows, row => ({ organizationId: row.organization_id, organizationName: row.organization_name,
          name: row.name, updatedAt: iso(row.updated_at) })),
        invitationsReported: list(reports.rows, row => ({ invitationId: row.invitation_id, organizationId: row.organization_id,
          reason: row.reason, status: row.status, reportedAt: iso(row.created_at), closedAt: iso(row.closed_at) })),
        organizationsListingYouAsContact: list(contacts.rows, row => ({ organizationId: row.organization_id, contactFor: row.kind, name: row.name,
          email: row.email, updatedAt: iso(row.updated_at) })),
        connectedApps: list(connections.rows, row => ({ clientId: row.client_id, name: row.name,
          firstConnectedAt: iso(row.first_connected_at), lastSignedInAt: iso(row.last_signed_in_at), disconnectedAt: iso(row.disconnected_at) })),
        entryRequests: list(entryRequests.rows, row => ({ applicationId: row.application_id, applicationName: row.app_name, name: row.name,
          askedAt: iso(row.requested_at), declinedAt: iso(row.declined_at) })),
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
        ownerRequests: list(ownerRequests.rows, row => ({ requestId: row.id, organizationId: row.organization_id, organizationName: row.organization_name,
          part: row.asked ? 'asked to become an owner' : 'owner at the time', status: row.status, requestedAt: iso(row.requested_at), closedAt: iso(row.closed_at) })),
        recoveryRequests: list(recoveryRequests.rows, row => ({ requestId: row.id, status: row.status, requestedAt: iso(row.requested_at), closedAt: iso(row.closed_at) })),
        accountMerges: list(merges.rows, row => ({ mergeId: row.id, status: row.status, thisAccountCloses: row.closing, startedAt: iso(row.created_at),
          confirmedAt: iso(row.confirmed_at), mergedAt: iso(row.merged_at), endedAt: iso(row.ended_at) })),
        operatorRoles: list(roles.rows, row => ({ role: row.role, grantedAt: iso(row.granted_at), expiresAt: iso(row.expires_at), revokedAt: iso(row.revoked_at) })),
        appAccessRequests: list(accessRequests.rows, row => ({ requestId: row.id, organizationId: row.organization_id, organizationName: row.organization_name,
          applicationName: row.app_name, capability: row.capability, reason: row.reason, daysAsked: row.requested_days, state: row.state,
          requestedAt: iso(row.requested_at), expiresAt: iso(row.expires_at), decidedAt: iso(row.decided_at), decisionNote: row.decision_note })),
        jobs: list(jobs.rows, row => ({ organizationId: row.organization_id, organizationName: row.organization_name, job: row.job,
          startedAt: iso(row.started_at), endedAt: iso(row.ended_at), endReason: row.end_reason })),
        guestOrSupplier: list(participation.rows, row => ({ organizationId: row.organization_id, organizationName: row.organization_name, kind: row.kind,
          supplierName: row.supplier_name, endsAt: iso(row.ends_at), setAt: iso(row.set_at), endedAt: iso(row.ended_at), endReason: row.end_reason })),
        capabilitiesLent: list(delegations.rows, row => ({ delegationId: row.id, direction: row.direction, organizationId: row.organization_id,
          organizationName: row.organization_name, applicationName: row.app_name, capability: row.capability, startsAt: iso(row.starts_at),
          endsAt: iso(row.ends_at), note: row.note, endedAt: iso(row.ended_at), endReason: row.end_reason })),
        servicesAndAgents: list(machines.rows, row => ({ id: row.id, kind: row.kind, name: row.name, purpose: row.purpose, status: row.status,
          organizationId: row.organization_id, youRegisteredIt: row.created, youAreResponsible: row.responsible,
          createdAt: iso(row.created_at), expiresAt: iso(row.expires_at) })),
        agentPermissions: list(agentPermissions.rows, row => ({ permissionId: row.id, agentName: row.agent, applicationName: row.app, access: row.access,
          allowedAt: iso(row.allowed_at), expiresAt: iso(row.expires_at), endedAt: iso(row.ended_at), endReason: row.end_reason })),
        agentChangeRequests: list(agentChanges.rows, row => ({ changeId: row.id, agentName: row.agent, applicationName: row.app, askedFor: row.summary,
          requestedAt: iso(row.requested_at), answer: row.answer, answeredAt: iso(row.answered_at), usedAt: iso(row.used_at) })),
        sharingDecisions: list(sharing.rows, row => ({ appName: row.app, companyName: row.company, purpose: row.purpose, choice: row.choice, sharedName: row.share_name,
          sharedEmail: row.share_email, sharedOrganization: row.organization, wordingShown: row.wording, language: row.language, decidedAt: iso(row.decided_at), askAgainAt: iso(row.ask_again_at) })),
        identityChecks: list(identityChecks.rows, row => ({ checkedBy: 'ZeroTrust Verify', outcome: row.outcome, decidedAt: iso(row.decided_at),
          caseReference: row.case_reference, evidenceReference: row.evidence_reference })),
        termsAccepted: list(acceptedTerms.rows, row => ({ version: row.version, termsPage: row.terms_url, privacyPage: row.privacy_url, acceptedAt: iso(row.accepted_at) })),
      };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
