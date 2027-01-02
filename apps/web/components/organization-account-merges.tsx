import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { MemberName } from '@/components/member-name';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { shortPersonId } from '@/lib/member-names';
import type { OrganizationMerge } from '@/lib/organization-account-merges';

/** MRG-001: owners see a member's two accounts being joined, and can stop it or agree to the higher role. */
export function OrganizationAccountMerges({ id, viewerId, merges }: { id: string; viewerId: string; merges: OrganizationMerge[] | null }) {
  if (!merges) return <AvailabilityPanel title="Accounts being joined could not be checked" description="Other parts of this page still work. Refresh to try again." action={<RetryButton />} />;
  if (!merges.length) return null;
  const action = `/organizations/${id}/account-merges/action`;
  return <section id="account-merges" className="context-grid"><SurfaceCard title="A member is joining two accounts">
    <ul className="context-list">{merges.map(merge => {
      const own = merge.closingPersonId === viewerId || merge.stayingPersonId === viewerId;
      const button = (kind: 'stop' | 'agree_role', label: string, pending: string, confirm: string) => <ActionForm className="inline-form" action={action} method="post" pendingLabel={pending} confirmMessage={confirm}>
        <input type="hidden" name="action" value={kind} /><input type="hidden" name="mergeId" value={merge.id} />
        <button className={`button button-compact ${kind === 'stop' ? 'button-danger' : 'button-secondary'}`} type="submit">{label}</button></ActionForm>;
      return <li key={merge.id}><div>
        <MemberName organizationId={id} id={merge.closingPersonId} />, {merge.role}, showed that they also hold {merge.stayingRole ? <><MemberName organizationId={id} id={merge.stayingPersonId} />, {merge.stayingRole}</> : <>the account with ID {shortPersonId(merge.stayingPersonId)}</>}.
        {' '}From <LocalTime value={merge.endsAt} /> at the earliest, that second account takes this place and the first one closes.
        {merge.higherRole === 'needs_owner' && <> It stays {merge.stayingRole} unless an owner agrees to {merge.role}.</>}
        {merge.higherRole === 'agreed' && <> An owner agreed: it becomes {merge.role}.</>}
        {merge.higherRole === 'moves' && <> It becomes {merge.role}, because no other owner is left to decide.</>}
        {own && <><br />These are your own accounts, so another owner decides about the role.</>}</div>
        <div className="context-actions">
          {merge.higherRole === 'needs_owner' && !own && button('agree_role', `Agree to ${merge.role}`, 'Saving…', `Give the account that stays the role ${merge.role} here?`)}
          {button('stop', 'Stop it', 'Stopping…', 'Stop joining these two accounts? Both stay as they are, everywhere. The person sees that an owner stopped it.')}
        </div></li>;
    })}</ul>
  </SurfaceCard></section>;
}
