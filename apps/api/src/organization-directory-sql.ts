/** DIR-004. SQL for "the public may see this organization", for organizations o
 * joined with organization_directory_entries d. An organization without an
 * owner who can act is left out, because nobody could take it down. */
export const publicOrganizationCondition = `d.listed AND NOT d.blocked AND o.status='active'
        AND EXISTS (SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id
          WHERE m.organization_id=o.id AND m.role='owner' AND m.status='active' AND p.status='active')`;

/** The listed organization that owns application a, as owner_public_id and owner_name. Both are null for any other owner. */
export const listedOwnerJoin = `LEFT JOIN LATERAL (SELECT d.public_id AS owner_public_id,o.name AS owner_name
          FROM organization_directory_entries d JOIN organizations o ON o.id=d.organization_id
          WHERE d.organization_id=a.owner_organization_id AND ${publicOrganizationCondition}) listed_owner ON true`;
