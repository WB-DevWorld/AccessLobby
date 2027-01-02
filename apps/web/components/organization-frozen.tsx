import { notLegalOwner, whySecondOwner } from '@/lib/second-owner';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { SurfaceCard } from '@/components/ui';
import { memberLabel } from '@/lib/member-names';
import type { OrganizationStanding } from '@/lib/organization-suspension';

/** OWN-006: what people see instead of the organization while it has no second owner. `invite` is for owners and administrators. */
export function OrganizationFrozen({ standing, frozen, personId, invite }: { standing: OrganizationStanding; frozen: NonNullable<OrganizationStanding['frozen']>;
  personId: string; invite: ReactNode }) {
  const owner = standing.role === 'owner', { name } = standing;
  return <section className="context-grid" aria-label="Frozen organization">
    <SurfaceCard title="This organization is frozen">
      <p>{name} needs a <strong>second owner</strong>. The time to add one has passed{standing.since && <>, so it has been frozen since <LocalTime value={standing.since} dateOnly /></>}.</p>
      <p>Nobody can work for it or change anything here until it has a second owner. Then everything works again at once.</p>
      <p>Nothing was deleted. Your own account and your other organizations work as before, and the apps that belong to {name} keep running for the people who use them.</p>
      {!owner && <p>Only an owner can choose the second one. {standing.role === 'administrator' ? <>If no owner can be reached any more, you can <Link className="text-link inline-text-link" href={`/organizations/${standing.id}/new-owner`}>ask to become an owner</Link>.</> : 'Ask an owner of the organization.'}</p>}
    </SurfaceCard>
    {owner && <SurfaceCard title="Make someone owner">
      <p>{whySecondOwner} {notLegalOwner}</p>
      <p>Choose a cofounder or someone else you trust, not another account of your own. An owner has the same rights as you, and can also remove you.</p>
      {frozen.candidates.length ? <ul className="context-list">{frozen.candidates.map(item => { const label = memberLabel(item.personId, item.name); return <li key={item.personId}>
        <div>{item.name ? <strong>{item.name}</strong> : 'Member'} · ID <code>{item.personId.slice(0, 8)}</code> · {item.role}</div>
        <ActionForm action="/contexts/action" method="post" pendingLabel="Saving…">
          <input type="hidden" name="intent" value="role" /><input type="hidden" name="organizationId" value={standing.id} /><input type="hidden" name="personId" value={item.personId} />
          <input type="hidden" name="role" value="owner" /><input type="hidden" name="expectedRole" value={item.role} />
          <button className="button button-primary" type="submit" aria-label={`Make owner: ${label}`} data-confirm={`Make ${label} an owner of ${name}? They get the same rights as you, and can also remove you. ${notLegalOwner}`}>Make owner</button>
        </ActionForm></li>; })}</ul> : <p>There is nobody here yet who can become owner. Invite someone first. Once they have joined, come back to this page.</p>}
    </SurfaceCard>}
    {invite}
    <SurfaceCard title="Leave this organization">
      <p>{owner ? 'You can leave once there is another owner.' : 'You can leave now. To come back later you need a new invitation.'}</p>
      {!owner && <ActionForm action="/contexts/action" method="post">
        <input type="hidden" name="intent" value="leave" /><input type="hidden" name="organizationId" value={standing.id} /><input type="hidden" name="personId" value={personId} />
        <button className="button button-secondary" type="submit" data-confirm={`Leave ${name}? You will need a new invitation to come back.`}>Leave organization</button>
      </ActionForm>}
    </SurfaceCard>
  </section>;
}
