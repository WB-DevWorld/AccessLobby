/** A setting: a lawyer still has to confirm the period. */
export const deletionDays = 30;

/** SQL: the private ID the app had for the person of permission `d` at `moment`. */
const receivedId = (moment: string) => `CROSS JOIN LATERAL (SELECT i.subject FROM external_subject_uses u JOIN external_subjects i ON i.space_id=u.space_id AND i.person_id=u.person_id
    WHERE u.application_id=d.application_id AND u.person_id=d.person_id AND u.first_used_at<=${moment} ORDER BY u.first_used_at DESC LIMIT 1) s`;

/**
 * SQL: permissions that ended, in full or for one item, by the
 * person's own answer. An item counts only if no later permission
 * shares it again. A completed account deletion ends every permission. An app
 * that never received a private ID has nothing to delete.
 */
const later = (item: string, shared = (row: string) => `${row}.${item}`) => `(${shared('d')} AND n.version IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sharing_decisions m WHERE m.person_id=d.person_id
  AND m.application_id=d.application_id AND m.purpose_code=d.purpose_code AND m.version>d.version AND ${shared('m')}))`;
const endedByPerson = (where: string) => `SELECT d.person_id,d.application_id,d.purpose_code,d.version,0 AS organization_answer,r.owner_organization_id AS organization_id,s.subject,e.ended_at,
    e.everything,e.name,e.email,e.work,x.confirmed_at,e.ended_at+make_interval(days=>${deletionDays}) AS delete_by
  FROM sharing_requests r JOIN sharing_decisions d ON d.request_id=r.id AND d.choice='allowed'
  LEFT JOIN sharing_decisions n ON n.person_id=d.person_id AND n.application_id=d.application_id AND n.purpose_code=d.purpose_code AND n.version=d.version+1
  LEFT JOIN LATERAL (SELECT min(q.closed_at) AS at FROM account_deletion_requests q WHERE q.person_id=d.person_id AND q.status='completed') q ON n.version IS NULL
  CROSS JOIN LATERAL (SELECT coalesce(n.decided_at,q.at) AS ended_at,${later('share_name')} AS name,${later('share_email')} AS email,
    ${later('share_organization_id', row => row === 'd' ? 'd.share_organization_id IS NOT NULL' : 'm.share_organization_id=d.share_organization_id')} AS work,
    NOT EXISTS(SELECT 1 FROM sharing_decisions m WHERE m.person_id=d.person_id AND m.application_id=d.application_id AND m.purpose_code=d.purpose_code
      AND m.version>d.version AND m.choice='allowed') AS everything) e
  ${receivedId('e.ended_at')}
  LEFT JOIN sharing_deletions x ON x.person_id=d.person_id AND x.application_id=d.application_id AND x.purpose_code=d.purpose_code AND x.version=d.version
  WHERE ${where} AND e.ended_at IS NOT NULL AND (e.everything OR e.name OR e.email OR e.work)`;

/**
 * SQL, CNS-005: work details that ended because the organization stopped sharing
 * or its installation of the app ended, while the member's own permission still
 * included them. `organization_answer` is the answer that ended, so allowing and
 * stopping again is a new stop. An organization that allows the app now has none.
 */
const endedByOrganization = (where: string) => `SELECT d.person_id,d.application_id,d.purpose_code,d.version,z.version AS organization_answer,r.owner_organization_id AS organization_id,s.subject,z.ended_at,
    false AS everything,false AS name,false AS email,true AS work,x.confirmed_at,z.ended_at+make_interval(days=>${deletionDays}) AS delete_by
  FROM sharing_requests r JOIN sharing_decisions d ON d.request_id=r.id AND d.share_organization_id IS NOT NULL
  LEFT JOIN sharing_decisions n ON n.person_id=d.person_id AND n.application_id=d.application_id AND n.purpose_code=d.purpose_code AND n.version=d.version+1
  CROSS JOIN LATERAL (SELECT w.version,least(i.ended_at,(SELECT min(c.decided_at) FROM organization_sharing_decisions c WHERE c.organization_id=w.organization_id
      AND c.application_id=w.application_id AND c.purpose_code=w.purpose_code AND c.version>w.version)) AS ended_at
    FROM organization_sharing_decisions w JOIN organization_installations i ON i.id=w.installation_id
    WHERE w.organization_id=d.share_organization_id AND w.application_id=d.application_id AND w.purpose_code=d.purpose_code AND w.choice='allowed' ORDER BY w.version DESC LIMIT 1) z
  ${receivedId('z.ended_at')}
  LEFT JOIN organization_stop_deletions x ON x.person_id=d.person_id AND x.application_id=d.application_id AND x.purpose_code=d.purpose_code AND x.version=d.version AND x.organization_answer=z.version
  WHERE ${where} AND z.ended_at>d.decided_at AND (n.version IS NULL OR n.decided_at>z.ended_at)`;

/** SQL: everything a company has to delete. `where` filters on the request `r` or the permission `d`. */
export const endedPermissions = (where: string) => `${endedByPerson(where)} UNION ALL ${endedByOrganization(where)}`;
