/**
 * SQL, rule 3: `organization` currently allows request `request` for its app.
 * The installation is confirmed and still the publisher's, and the newest answer
 * of the organization allows exactly this version of the request.
 */
export const organizationAllows = (organization: string, request: string) => `EXISTS(SELECT 1 FROM sharing_requests wr
  JOIN applications wa ON wa.id=wr.application_id AND wa.owner_organization_id=wr.owner_organization_id
  JOIN organizations wo ON wo.id=${organization} AND wo.status='active'
  JOIN organization_installations wi ON wi.application_id=wr.application_id AND wi.organization_id=wo.id AND wi.state='confirmed' AND wi.publisher_organization_id=wr.owner_organization_id
  JOIN organization_sharing_decisions wd ON wd.request_id=wr.id AND wd.organization_id=wo.id AND wd.installation_id=wi.id AND wd.choice='allowed'
  WHERE wr.id=${request} AND wr.work_need<>'none' AND NOT EXISTS(SELECT 1 FROM organization_sharing_decisions wn WHERE wn.organization_id=wd.organization_id
    AND wn.application_id=wd.application_id AND wn.purpose_code=wd.purpose_code AND wn.version>wd.version))`;
/** SQL: `person` may share `organization` for `request` right now. A guest or supplier past their end date (GUEST-001) may not. */
export const workDetailsStand = (organization: string, person: string, request: string) => `(EXISTS(SELECT 1 FROM organization_memberships wm
  WHERE wm.organization_id=${organization} AND wm.person_id=${person} AND wm.status='active')
  AND NOT EXISTS(SELECT 1 FROM organization_external_participants xp JOIN organization_membership_periods pp ON pp.id=xp.term_id AND pp.ended_at IS NULL
    WHERE pp.organization_id=${organization} AND pp.person_id=${person} AND xp.ended_at IS NULL AND xp.ends_at<=clock_timestamp()) AND ${organizationAllows(organization, request)})`;
