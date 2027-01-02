import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { EmailListField } from '@/components/email-list-field';
import { MemberName } from '@/components/member-name';
import { InviterNameField } from '@/components/inviter-name-field';
import { InvitationShareLink } from '@/components/invitation-share-link';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { emailDeliveryText, emailInvitationsHref, emailInvitationStates, type EmailInvitation, type EmailInvitationFilters,
  type EmailInvitations } from '@/lib/email-invitations';
import { invitationUrl } from '@/lib/invitation-links';

function Invitation({ organizationId, item, origin }: { organizationId: string; item: EmailInvitation; origin: string }) {
  const href = invitationUrl(origin, item.id), who = item.email ?? 'Address removed';
  return <li>
    <div><strong>{who}</strong> · {item.role}<br />{emailInvitationStates[item.status]}</div>
    {item.status === 'pending' ? <p>{emailDeliveryText[item.delivery]} It can be used until <LocalTime value={item.expiresAt} />.</p> :
      <p>{item.status === 'expired' ? <LocalTime value={item.expiresAt} /> : item.decidedAt && <LocalTime value={item.decidedAt} />}
        {item.memberPersonId && <> Member: <MemberName organizationId={organizationId} id={item.memberPersonId} /></>}</p>}
    {item.status === 'pending' && href && <InvitationShareLink href={href} />}
    {item.canRevoke && <ActionForm action={`/organizations/${organizationId}/email-invitations/action`} method="post" pendingLabel="Withdrawing…">
      <input type="hidden" name="intent" value="revoke" /><input type="hidden" name="invitationId" value={item.id} />
      <button className="button button-secondary" type="submit" aria-label={`Withdraw invitation for ${who}`}
        data-confirm={`Withdraw the invitation for ${who}? The link in the email will stop working.`}>Withdraw invitation</button>
    </ActionForm>}
  </li>;
}

/** `query` is null on the overview, which shows only invitations waiting for an answer. */
export function EmailInvitationsCard({ organizationId, organizationName, owner, data, query, origin, oneAtATime = false }: {
  organizationId: string; organizationName: string; owner: boolean; data: EmailInvitations | null; query: EmailInvitationFilters | null; origin: string;
  /** OWN-006: in a frozen organization, without the list and the older invitations. */
  oneAtATime?: boolean }) {
  if (!data) return <SurfaceCard title="Invite by email"><AvailabilityPanel title="Email invitations could not be checked"
    description="Nothing has changed. Try again before inviting someone." action={<RetryButton />} /></SurfaceCard>;
  const sends = data.emailDelivery === 'on';
  return <SurfaceCard title="Invite by email">
    <p>{sends ? <>We’ll email a link to join <strong>{organizationName}</strong>. It works for seven days.</> :
      <>AccessLobby can’t send email here yet. Create the invitation, then share its link yourself. It works for seven days.</>}</p>
    <ActionForm className="context-form" action={`/organizations/${organizationId}/email-invitations/action`} method="post"
      pendingLabel={sends ? 'Sending…' : 'Creating…'}>
      <input type="hidden" name="intent" value="create" />
      <label htmlFor="email-invite-address">Email address</label>
      <input id="email-invite-address" name="email" type="email" required maxLength={254} autoComplete="off" autoCapitalize="none" spellCheck={false}
        aria-describedby="email-invite-help" />
      <p id="email-invite-help" className="hero-note">They don’t need an account yet. Only someone who signs in with this address, and has confirmed it, can accept.</p>
      <label htmlFor="email-invite-role">Role after joining</label>
      <select id="email-invite-role" name="role"><option value="member">Member</option>{owner && <option value="administrator">Administrator</option>}</select>
      <InviterNameField id="email-invite-name" />
      <button className="button button-primary" type="submit">{sends ? 'Send invitation' : 'Create invitation link'}</button>
    </ActionForm>
    {!oneAtATime && <details className="information-details"><summary>Invite several people at once</summary>
      <ActionForm className="context-form" action={`/organizations/${organizationId}/email-invitations/action`} method="post" pendingLabel={sends ? 'Sending…' : 'Creating…'}>
        <input type="hidden" name="intent" value="create-many" />
        <EmailListField id="email-invite-list" />
        <label htmlFor="email-invite-list-role">Role after joining, for everyone on the list</label>
        <select id="email-invite-list-role" name="role"><option value="member">Member</option>{owner && <option value="administrator">Administrator</option>}</select>
        <InviterNameField id="email-invite-list-name" />
        <button className="button button-primary" type="submit">{sends ? 'Send invitations' : 'Create invitation links'}</button>
      </ActionForm>
    </details>}
    <h3>{query ? 'Email invitations' : 'Waiting for an answer'}</h3>
    {query && <form method="get" action={`/organizations/${organizationId}`} className="context-form" aria-label="Find email invitations">
      <input type="hidden" name="section" value="email-invitations" />
      <label htmlFor="email-invitation-status">Show</label>
      <select id="email-invitation-status" name="status" defaultValue={query.status ?? ''}><option value="">All invitations</option>
        {Object.entries(emailInvitationStates).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      <button className="button button-secondary" type="submit">Show invitations</button>
    </form>}
    {data.invitations.length === 0 ? <p>{!query ? 'No one has an email invitation waiting.' : query.status || query.after ? 'No invitations match.' : 'You have not invited anyone by email yet.'}</p> :
      <ul className="context-list">{data.invitations.map(item => <Invitation key={item.id} organizationId={organizationId} item={item} origin={origin} />)}</ul>}
    {query ? data.nextCursor && <Link className="text-link" href={emailInvitationsHref(organizationId, { ...query, after: data.nextCursor })}>Older invitations</Link> : !oneAtATime &&
      <p><Link className="text-link" href={emailInvitationsHref(organizationId)}>All email invitations</Link></p>}
  </SurfaceCard>;
}
