import type { AuthenticatedSubject } from './auth.js';
import { companyCheckStands, companyTerms } from './company-checks.js';
import { requestAppSignOut } from './external-session-endings.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';
import { SharingStopStore } from './sharing-stops.js';
import { currentRequest, wordingHash, type Need } from './sharing-permissions.js';

/**
 * CNS-004, rule 3: an organization's owners and administrators decide whether an
 * outside app may ask its members for work details. Allowing shares nothing by
 * itself: each member still decides for themselves.
 */
export const organizationSharingContract = 'accesslobby.organization-sharing.v0.1' as const;
export type OrganizationChoice = 'allowed' | 'refused' | 'withdrawn' | 'not_asked' | 'request_changed';
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

export function organizationWording(facts: { organization: string; company: string; app: string; purpose: string; work: Need }): string {
  return [
    `${facts.company} asks ${facts.organization} to allow ${facts.app} to receive work details.`,
    `Purpose, in the company’s words: ${facts.purpose}`,
    'For each member who also agrees, it receives the name of your organization, the workspace reference you gave this app, and the member’s role: owner, administrator or member.',
    'It receives nothing about members who do not agree, and no list of members.',
    facts.work === 'needed' ? 'Members cannot use the app without sharing these.' : 'Members can use the app without sharing these.',
    'You can stop this at any time. The app then receives no more work details, and its members’ sign-ins end.',
  ].join('\n');
}

interface AppRow { installation_id: string; revision: string; state: string; application_id: string; app: string; publisher: string; company: string | null; privacy_notice_url: string | null; checked: boolean; expires_at: Date }
interface RequestRow { id: string; application_id: string; purpose_code: string; purpose: string; work_need: Need; choice: string | null; answered: string | null }

export class OrganizationSharingStore extends SharingStopStore {
  /** The organization's outside apps in one call: offers, confirmed apps, and what each may ask members. */
  async outsideApps(personId: string, actor: AuthenticatedSubject, organizationId: unknown) {
    return this.transaction(async db => {
      const organization = await this.manager(db, personId, actor, organizationId, 'SHARE');
      const apps = (await db.query<AppRow>(`SELECT i.id AS installation_id,i.revision::text AS revision,i.state,i.application_id,a.name AS app,p.name AS publisher,i.expires_at,
          k.legal_name AS company,k.privacy_notice_url,${companyCheckStands('p.id', '$2')} AS checked
        FROM organization_installations i JOIN applications a ON a.id=i.application_id AND a.trust_class='external' JOIN organizations p ON p.id=i.publisher_organization_id
        LEFT JOIN LATERAL (SELECT legal_name,privacy_notice_url FROM company_checks WHERE organization_id=p.id AND status='approved' ORDER BY version DESC LIMIT 1) k ON true
        WHERE i.organization_id=$1 AND (i.state='confirmed' OR (i.state='offered' AND i.expires_at>clock_timestamp())) ORDER BY a.name,i.id LIMIT 50`, [organization.id, companyTerms.version])).rows;
      const requests = (await db.query<RequestRow>(`SELECT r.id,r.application_id,r.purpose_code,r.purpose,r.work_need,d.choice,d.request_id AS answered FROM sharing_requests r
        JOIN organization_installations i ON i.application_id=r.application_id AND i.organization_id=$1 AND i.state='confirmed' AND i.publisher_organization_id=r.owner_organization_id
        LEFT JOIN LATERAL (SELECT choice,request_id FROM organization_sharing_decisions WHERE organization_id=$1 AND application_id=r.application_id AND purpose_code=r.purpose_code
          AND installation_id=i.id ORDER BY version DESC LIMIT 1) d ON true
        WHERE r.status='approved' AND r.work_need<>'none' AND NOT EXISTS(SELECT 1 FROM sharing_requests n WHERE n.application_id=r.application_id AND n.purpose_code=r.purpose_code
          AND n.status='approved' AND n.version>r.version) ORDER BY r.purpose_code LIMIT 200`, [organization.id])).rows;
      await this.person(db, personId, actor, 'share');
      return { contract: organizationSharingContract, organization: { id: organization.id, name: organization.name }, applications: apps.map(app => ({
        installationId: app.installation_id, revision: app.revision, state: app.state, applicationId: app.application_id, app: app.app, company: app.company ?? app.publisher,
        privacyNoticeUrl: app.privacy_notice_url, companyChecked: app.checked, offerEndsAt: app.state === 'offered' ? app.expires_at.toISOString() : null,
        requests: requests.filter(row => row.application_id === app.application_id).map(row => {
          const wording = organizationWording({ organization: organization.name, company: app.company ?? app.publisher, app: app.app, purpose: row.purpose, work: row.work_need });
          const choice: OrganizationChoice = !row.choice ? 'not_asked' : row.choice === 'allowed' && row.answered !== row.id ? 'request_changed' : row.choice as OrganizationChoice;
          return { requestId: row.id, purposeCode: row.purpose_code, wording, wordingHash: wordingHash(wording), choice };
        }) })) };
    }, actor.expiresAt);
  }

  /** Body `{applicationId, purposeCode, requestId, wordingHash, choice}`. Stopping needs no current request and always works. */
  async decideForOrganization(personId: string, actor: AuthenticatedSubject, organizationId: unknown, input: unknown) {
    const body = input as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Object.keys(body).sort().join() !== 'applicationId,choice,purposeCode,requestId,wordingHash' || !validId(body.applicationId) || !validId(body.requestId) ||
        typeof body.purposeCode !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(body.purposeCode) || typeof body.wordingHash !== 'string' ||
        (body.choice !== 'allowed' && body.choice !== 'refused' && body.choice !== 'withdrawn')) return fail(400, 'invalid_organization_sharing');
    const { purposeCode, choice } = body, applicationId = body.applicationId.toLowerCase();
    return this.transaction(async db => {
      const app = (await db.query<{ name: string }>("SELECT name FROM applications WHERE id=$1 AND trust_class='external' FOR SHARE", [applicationId])).rows[0];
      const organization = await this.manager(db, personId, actor, organizationId, 'UPDATE');
      const last = (await db.query<{ version: number; choice: string; request_id: string; installation_id: string; wording: string }>(`SELECT version,choice,request_id,installation_id,wording
        FROM organization_sharing_decisions WHERE organization_id=$1 AND application_id=$2 AND purpose_code=$3 ORDER BY version DESC LIMIT 1`, [organization.id, applicationId, purposeCode])).rows[0];
      const save = async (requestId: string, installationId: string, wording: string) => {
        if (last?.choice === choice && last.request_id === requestId && last.installation_id === installationId) return { contract: organizationSharingContract, choice, changed: false };
        await db.query(`INSERT INTO organization_sharing_decisions(organization_id,application_id,purpose_code,version,request_id,installation_id,choice,wording,decided_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [organization.id, applicationId, purposeCode, (last?.version ?? 0) + 1, requestId, installationId, choice, wording, personId]);
        await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [applicationId, personId, `application.organization_sharing_${choice}`]);
        if (last?.choice === 'allowed' && choice !== 'allowed') {
          const people = (await db.query<{ person_id: string }>(`SELECT d.person_id FROM sharing_decisions d WHERE d.share_organization_id=$1 AND d.application_id=$2 AND d.purpose_code=$3
            AND NOT EXISTS(SELECT 1 FROM sharing_decisions n WHERE n.person_id=d.person_id AND n.application_id=d.application_id AND n.purpose_code=d.purpose_code AND n.version>d.version)`,
          [organization.id, applicationId, purposeCode])).rows;
          for (const row of people) await requestAppSignOut(db, row.person_id, applicationId);
        }
        await this.person(db, personId, actor, 'share');
        return { contract: organizationSharingContract, choice, changed: true };
      };
      if (choice === 'withdrawn') {
        if (!app || !last) return fail(404, 'organization_sharing_not_found');
        return last.choice === 'allowed' ? save(last.request_id, last.installation_id, last.wording) : { contract: organizationSharingContract, choice: last.choice, changed: false };
      }
      const request = app && (await db.query<{ id: string; purpose: string; work_need: Need; company: string }>(currentRequest, [applicationId, purposeCode, companyTerms.version])).rows[0];
      const installation = (await db.query<{ id: string }>(`SELECT i.id FROM organization_installations i JOIN applications a ON a.id=i.application_id AND a.owner_organization_id=i.publisher_organization_id
        WHERE i.organization_id=$1 AND i.application_id=$2 AND i.state='confirmed'`, [organization.id, applicationId])).rows[0];
      if (!app || !request || request.work_need === 'none' || !installation) return fail(404, 'organization_sharing_not_found');
      const wording = organizationWording({ organization: organization.name, company: request.company, app: app.name, purpose: request.purpose, work: request.work_need });
      if (body.requestId !== request.id || body.wordingHash !== wordingHash(wording)) return fail(409, 'sharing_request_changed');
      return save(request.id, installation.id, wording);
    }, actor.expiresAt);
  }
}
