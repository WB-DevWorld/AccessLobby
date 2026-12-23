/** A setting: a lawyer still has to confirm the period. */
export const deletionDays = 30;

/**
 * SQL: permissions that ended, in full or for one item. `where` filters on the
 * request `r`. An item counts only if no later permission
 * shares it again. A completed account deletion ends every permission. An app
 * that never received a private ID has nothing to delete.
 */
const later = (item: string, shared = (row: string) => `${row}.${item}`) => `(${shared('d')} AND n.version IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sharing_decisions m WHERE m.person_id=d.person_id
  AND m.application_id=d.application_id AND m.purpose_code=d.purpose_code AND m.version>d.version AND ${shared('m')}))`;
export const endedPermissions = (where: string) => `SELECT d.person_id,d.application_id,d.purpose_code,d.version,r.owner_organization_id AS organization_id,s.subject,e.ended_at,
    e.everything,e.name,e.email,e.work,x.confirmed_at,e.ended_at+make_interval(days=>${deletionDays}) AS delete_by
  FROM sharing_requests r JOIN sharing_decisions d ON d.request_id=r.id AND d.choice='allowed'
  LEFT JOIN sharing_decisions n ON n.person_id=d.person_id AND n.application_id=d.application_id AND n.purpose_code=d.purpose_code AND n.version=d.version+1
  LEFT JOIN LATERAL (SELECT min(q.closed_at) AS at FROM account_deletion_requests q WHERE q.person_id=d.person_id AND q.status='completed') q ON n.version IS NULL
  CROSS JOIN LATERAL (SELECT coalesce(n.decided_at,q.at) AS ended_at,${later('share_name')} AS name,${later('share_email')} AS email,
    ${later('share_organization_id', row => row === 'd' ? 'd.share_organization_id IS NOT NULL' : 'm.share_organization_id=d.share_organization_id')} AS work,
    NOT EXISTS(SELECT 1 FROM sharing_decisions m WHERE m.person_id=d.person_id AND m.application_id=d.application_id AND m.purpose_code=d.purpose_code
      AND m.version>d.version AND m.choice='allowed') AS everything) e
  CROSS JOIN LATERAL (SELECT i.subject FROM external_subject_uses u JOIN external_subjects i ON i.space_id=u.space_id AND i.person_id=u.person_id
    WHERE u.application_id=d.application_id AND u.person_id=d.person_id AND u.first_used_at<=e.ended_at ORDER BY u.first_used_at DESC LIMIT 1) s
  LEFT JOIN sharing_deletions x ON x.person_id=d.person_id AND x.application_id=d.application_id AND x.purpose_code=d.purpose_code AND x.version=d.version
  WHERE ${where} AND e.ended_at IS NOT NULL AND (e.everything OR e.name OR e.email OR e.work)`;
