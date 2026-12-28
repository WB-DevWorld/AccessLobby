import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { SupportContact } from '@/components/public-shell';
import { SurfaceCard } from '@/components/ui';
import type { LegalLinks } from '@/lib/legal-link-defaults';
import { suspensionReasons, type OrganizationStanding } from '@/lib/organization-suspension';

/** ORG-003: what a member sees instead of the organization while it is suspended. */
export function OrganizationSuspended({ standing, personId, legal }: { standing: OrganizationStanding; personId: string; legal: LegalLinks }) {
  const why = standing.reason ? suspensionReasons[standing.reason].told : null, runs = standing.role !== 'member';
  return <section className="context-grid" aria-label="Suspended organization">
    <SurfaceCard title="This organization is suspended">
      <p>AccessLobby suspended {standing.name}{standing.since && <> on <LocalTime value={standing.since} dateOnly /></>}. Until that is lifted, nobody can work for it in connected apps or change anything here.</p>
      {why && <p>{why}</p>}
      <p>Nothing was deleted. Your own account and your other organizations work as before.</p>
      <p>{runs ? <>Do you think this is a mistake? <SupportContact legal={legal} fallback={<Link className="text-link inline-text-link" href="/help#support">See account help</Link>} />. Name the organization when you write.</>
        : 'Its owners can see more, and can ask AccessLobby about it.'}</p>
    </SurfaceCard>
    <SurfaceCard title="Leave this organization">
      <p>You can leave now. To come back later you need a new invitation.</p>
      <ActionForm action="/contexts/action" method="post">
        <input type="hidden" name="intent" value="leave" /><input type="hidden" name="organizationId" value={standing.id} /><input type="hidden" name="personId" value={personId} />
        <button className="button button-secondary" type="submit" data-confirm={`Leave ${standing.name}? You will need a new invitation to come back.`}>Leave organization</button>
      </ActionForm>
    </SurfaceCard>
  </section>;
}
