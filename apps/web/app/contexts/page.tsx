import { ActionForm } from '@/components/action-form';
import { RetryButton } from '@/components/retry-button';
import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { contextError, contextNotice } from '@/lib/context-errors';
import { getContexts, selectedContext } from '@/lib/contexts';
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
  const current = organizations.find(org => org.id === active);

  return <AppShell active="contexts" title="Personal & organizations"
    description="Choose how you use AccessLobby. Each connected app manages its own permissions."
    personStatus={identity.person.status}>
    {error && <p className="context-alert" role="alert">{error}</p>}
    {notice && <p className="context-alert context-success" role="status">{notice}</p>}
    {!data ? <AvailabilityPanel title="Organizations could not be checked" description="Please try again before acting for an organization." action={<RetryButton />} /> : <>
      <p>Selected in AccessLobby: <strong>{current?.name ?? 'Personal use'}</strong></p>
      <section className="context-grid" aria-label="Your contexts">
        <SurfaceCard title="For yourself">
          <ActionForm action="/contexts/action" method="post">
            <input type="hidden" name="intent" value="select" />
            <button className="button button-secondary" type="submit" disabled={!active}>{!active ? 'Selected here' : 'Use personal account'}</button>
          </ActionForm>
        </SurfaceCard>
        {organizations.map(org =>
          <SurfaceCard title={org.name} key={org.id}>
            <p>Your role: <strong>{org.role}</strong></p>
            <ActionForm action="/contexts/action" method="post">
              <input type="hidden" name="intent" value="select" />
              <input type="hidden" name="organizationId" value={org.id} />
              <button className="button button-secondary" type="submit" disabled={active === org.id}>{active === org.id ? 'Selected here' : 'Select organization'}</button>
            </ActionForm>
            <p><Link className="text-link" href={`/organizations/${org.id}`}>View members and invitations</Link></p>
          </SurfaceCard>)}
      </section>
      <section id="invitations" tabIndex={-1} className="context-grid" aria-label="Organization actions">
        <SurfaceCard title="Invitations for you">
          {data.invitations.length === 0 ? <p>You have no pending invitations.</p> :
            <ul className="context-list">{data.invitations.map(invite => <li key={invite.id}>
              <strong>{invite.organizationName}</strong> · {invite.role}
              <p>Expires {new Date(invite.expiresAt).toLocaleDateString('en-US', { timeZone: 'UTC' })} UTC</p>
              <div className="context-actions">
                <ActionForm action="/contexts/action" method="post"><input type="hidden" name="intent" value="accept" /><input type="hidden" name="invitationId" value={invite.id} /><button className="button button-primary" type="submit">Accept</button></ActionForm>
                <ActionForm action="/contexts/action" method="post"><input type="hidden" name="intent" value="decline" /><input type="hidden" name="invitationId" value={invite.id} /><button className="button button-secondary" type="submit" data-confirm={`Decline the invitation to ${invite.organizationName}? You will need a new invitation to join later.`}>Decline</button></ActionForm>
              </div>
            </li>)}</ul>}
        </SurfaceCard>
        <SurfaceCard title="Create an organization">
          <p>You become its first owner.</p>
          <ActionForm action="/contexts/action" method="post" className="context-form">
            <input type="hidden" name="intent" value="create" />
            <label htmlFor="organization-name">Organization name</label>
            <input id="organization-name" name="name" type="text" minLength={2} maxLength={120} required />
            <button className="button button-primary" type="submit">Create organization</button>
          </ActionForm>
        </SurfaceCard>
      </section>
    </>}
  </AppShell>;
}
