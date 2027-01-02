import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { OrganizationFacts } from '@/components/organization-facts';
import { OwnerRequestAlert } from '@/components/owner-request-alert';
import { RetryButton } from '@/components/retry-button';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { OrganizationCreateForm } from '@/components/organization-profile';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { contextError, contextNotice } from '@/lib/context-errors';
import { getContexts, selectedContext } from '@/lib/contexts';
import { parseOrganizationFacts, sharedNames } from '@/lib/organization-facts';
import { currentPersonName } from '@/lib/current-name';
import { getCurrentIdentity } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Personal & organizations', robots: { index: false, follow: false } };

export default async function ContextPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo="/contexts" />;
  const data = await getContexts(identity.person.id);
  const query = await searchParams;
  const error = contextError(query.error);
  const notice = contextNotice(query.notice);
  const active = data ? await selectedContext(identity.person.id, data.contexts) : null;

  const organizations = data?.contexts.filter(c => c.type === 'organization') ?? [];
  const shared = sharedNames([...organizations, ...(data?.invitations ?? []).map(invite => ({ id: invite.organizationId, name: invite.organizationName }))]);
  const current = organizations.find(org => org.id === active);

  return <AppShell active="contexts" title="Personal & organizations"
    description="Choose how you use AccessLobby. Each connected app manages its own permissions."
    personStatus={identity.person.status}>
    {error && <p className="context-alert" role="alert">{error}</p>}
    {notice && <p className="context-alert context-success" role="status">{notice}</p>}
    <OwnerRequestAlert person={identity.person} />
    {!data ? <AvailabilityPanel title="Organizations could not be checked" description="Please try again before acting for an organization." action={<RetryButton />} /> : <>
      <p>Selected in AccessLobby: <strong>{current?.name ?? 'Personal use'}</strong>{current && shared.has(current.id) && <> (ID <code>{current.id.slice(0, 8)}</code>)</>}</p>
      {shared.size > 0 && <p className="context-alert" role="note">Some organizations here have the same name. Check their details before you choose.</p>}
      <section className="context-grid" aria-label="Your contexts">
        <SurfaceCard title="For yourself">
          <ActionForm action="/contexts/action" method="post">
            <input type="hidden" name="intent" value="select" />
            <button className="button button-secondary" type="submit" disabled={!active}>{!active ? 'Selected here' : 'Use personal account'}</button>
          </ActionForm>
        </SurfaceCard>
        {organizations.map(org =>
          <SurfaceCard title={org.name} key={org.id}>
            <p>Your role: <strong>{org.role}</strong>{org.participation && <> · {org.participation.kind === 'supplier' ? 'Supplier' : 'Guest'} until <LocalTime value={org.participation.endsAt} /></>}</p>
            {org.secondOwnerDueAt && <div className="invitation-notice"><strong>Needs a second owner by <LocalTime value={org.secondOwnerDueAt} dateOnly /></strong>
              <p>Otherwise it is frozen: nobody can work for it until there is one.</p>
              <Link href={`/organizations/${org.id}#notices`} aria-label={`What to do: ${org.name}`}>What to do →</Link></div>}
            {shared.has(org.id) && <dl><OrganizationFacts id={org.id} facts={parseOrganizationFacts(org)} /></dl>}
            <ActionForm action="/contexts/action" method="post">
              <input type="hidden" name="intent" value="select" />
              <input type="hidden" name="organizationId" value={org.id} />
              <button className="button button-secondary" type="submit" disabled={active === org.id}
                aria-label={shared.has(org.id) ? `${active === org.id ? 'Selected here' : 'Select organization'}: ${org.name}, ID ${org.id.slice(0, 8)}` : undefined}>{active === org.id ? 'Selected here' : 'Select organization'}</button>
            </ActionForm>
            <p><Link className="text-link" href={`/organizations/${org.id}`}>View members and invitations</Link></p>
          </SurfaceCard>)}
        {data.suspendedOrganizations?.map(org => <SurfaceCard title={org.name} key={org.id}>
          <p><StatusBadge tone="warning">{org.frozen ? 'Frozen' : 'Suspended'}</StatusBadge></p>
          <p>{org.frozen ? <>This organization needs a second owner{org.since && <>, and has been frozen since <LocalTime value={org.since} dateOnly /></>}. You cannot choose it now.</>
            : <>AccessLobby suspended this organization{org.since && <> on <LocalTime value={org.since} dateOnly /></>}. You cannot choose it now.</>}</p>
          <p><Link className="text-link" href={`/organizations/${org.id}`} aria-label={`${org.frozen && org.role === 'owner' ? 'Add a second owner' : 'What this means'}: ${org.name}`}>{org.frozen && org.role === 'owner' ? 'Add a second owner' : 'What this means'}</Link></p>
        </SurfaceCard>)}
      </section>
      <section id="invitations" tabIndex={-1} className="context-grid" aria-label="Organization actions">
        <SurfaceCard title="Invitations for you">
          {data.invitations.length === 0 ? <p>You have no pending invitations.</p> :
            <ul className="context-list">{data.invitations.map(invite => <li key={invite.id}>
              <strong>{invite.organizationName}</strong> · {invite.role}
              <p>{invite.inviterName && <>Invited by {invite.inviterName} · </>}Expires <LocalTime value={invite.expiresAt} dateOnly /></p>
              {shared.has(invite.organizationId) && <dl><OrganizationFacts id={invite.organizationId} facts={parseOrganizationFacts(invite.organization)} /></dl>}
              <p><Link className="text-link" href={`/invitations/${invite.id}`} aria-label={`Check the invitation to ${invite.organizationName} before you answer`}>Check who sent it</Link></p>
              <div className="context-actions">
                <ActionForm action="/contexts/action" method="post"><input type="hidden" name="intent" value="accept" /><input type="hidden" name="invitationId" value={invite.id} /><button className="button button-primary" type="submit">Accept</button></ActionForm>
                <ActionForm action="/contexts/action" method="post"><input type="hidden" name="intent" value="decline" /><input type="hidden" name="invitationId" value={invite.id} /><button className="button button-secondary" type="submit" data-confirm={`Decline the invitation to ${invite.organizationName}? You will need a new invitation to join later.`}>Decline</button></ActionForm>
              </div>
            </li>)}</ul>}
        </SurfaceCard>
        <SurfaceCard id="create-organization" title="Create an organization">
          <p>You become its first owner.</p>
          <OrganizationCreateForm suggestedName={await currentPersonName()} />
        </SurfaceCard>
      </section>
    </>}
  </AppShell>;
}
