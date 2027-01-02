import { notLegalOwner } from '@/lib/second-owner';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { MemberName } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { leavingNotices } from '@/lib/organization-leaving';
import { capabilityLabels, loadMemberChangePreview, memberChangeBlocks, memberChangeHref, memberChangeLabels, memberChangeQuery,
  type MemberChange, type MemberChangePerson, type MemberChangePreview } from '@/lib/member-changes';
import { loadOrganizationOverview, workspaceHref, workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Check member changes', robots: { index: false, follow: false } };
const roleNames = { owner: 'an owner', administrator: 'an administrator', member: 'a member' } as const;
const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`;

function effects(person: MemberChangePerson, preview: MemberChangePreview, you: boolean): string[] {
  const { change, organizationApps: apps } = preview, list: string[] = [];
  if (change === 'remove') list.push(you ? 'Your membership ends now.' : 'Their membership ends now.');
  else list.push(`Changes from ${person.role} to ${change}.`);
  if (person.invitationsWithdrawn) list.push(`${person.invitationsWithdrawn === 1 ? '1 invitation' : `${person.invitationsWithdrawn} invitations`} from ${you ? 'you' : 'them'} still waiting for an answer will be withdrawn.`);
  if (person.stopsManagingApps) list.push(`${you ? 'You' : 'They'} can no longer manage this organization’s ${apps.total === 1 ? 'app' : `${apps.total} apps`}: ${apps.names.join(', ')}${apps.total > apps.names.length ? ' and others' : ''}.`);
  if (change === 'owner') list.push('They can remove anyone, including you, and choose other owners.', `They become accountable for the organization’s account, like you. ${notLegalOwner}`);
  if (change === 'administrator' && person.role === 'member') list.push('They can invite and remove members, and manage this organization’s apps and contacts.');
  if (person.unitsLeft.length) list.push(`${you ? 'You' : 'They'} leave ${person.unitsLeft.length === 1 ? '' : `${person.unitsLeft.length} branches, departments or teams: `}${person.unitsLeft.slice(0, 5).join(', ')}${person.unitsLeft.length > 5 ? ' and others' : ''}.`);
  if (person.entryEnds.length) list.push(`${you ? 'You' : 'They'} can no longer enter ${person.entryEnds.slice(0, 5).join(', ')}${person.entryEnds.length > 5 ? ` and ${person.entryEnds.length - 5} more` : ''}.`);
  for (const access of person.companyAccess) list.push(`${you ? 'You' : 'They'} lose “${Object.hasOwn(capabilityLabels, access.permission) ? capabilityLabels[access.permission] : access.permission}” in ${access.application}.`);
  return list;
}

export default async function MemberChangePage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = workspacePath(id)!, members = workspaceHref(id, 'members')!, { notice: noticeCode, ...query } = await searchParams, asked = memberChangeQuery(query);
  const notice = typeof noticeCode === 'string' && Object.hasOwn(leavingNotices, noticeCode) ? leavingNotices[noticeCode] : null;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  const frame = (children: React.ReactNode, title = 'Check member changes', description = 'Nothing has changed yet.') =>
    <AppShell active="contexts" returnTo={path} title={title} description={description} personStatus={identity.person.status}
      actions={<Link className="button button-secondary button-compact" href={members}>Back to members</Link>}>{children}</AppShell>;
  if (!asked) return frame(<AvailabilityPanel title="This link is not valid" description="Choose the people and the change again." action={<Link className="text-link" href={members}>Choose members</Link>} />);
  if (asked === 'none') return frame(<AvailabilityPanel title="Nobody is selected" description="Tick at least one member, then choose the change." action={<Link className="text-link" href={members}>Choose members</Link>} />);
  const [overview, preview] = await Promise.all([loadOrganizationOverview(id, identity.person.id, identityApi), loadMemberChangePreview(id, asked, identityApi)]);
  if (overview.state === 'signed-out' || preview.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (preview.state === 'not-allowed' || overview.state === 'forbidden' || overview.state === 'not-found') {
    return frame(<AvailabilityPanel title="You cannot make this change" description="Your current role in this organization does not allow it." />);
  }
  if (overview.state !== 'ready' || preview.state !== 'ready') return frame(<AvailabilityPanel title="The effects could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />);
  const name = overview.data.organization.name, data = preview.data, change: MemberChange = data.change;
  const allowed = data.people.filter(item => item.blocked === null), refused = data.people.filter(item => item.blocked !== null);
  const you = identity.person.id.toLowerCase(), leaving = change === 'remove' && data.people.length === 1 && data.people[0]!.personId === you;
  const action = leaving ? `Leave ${name}` : change === 'remove' ? `Remove ${people(allowed.length)}` : `${memberChangeLabels[change]}: ${people(allowed.length)}`;
  const title = leaving ? `Leave ${name}?` : change === 'remove' ? `Remove from ${name}?` : `Change roles in ${name}?`;
  const own = leaving ? data.people[0]! : null;
  return frame(<>
    {notice && <p className={`context-alert${notice.role === 'status' ? ' context-success' : ''}`} role={notice.role}>{notice.text}</p>}
    {refused.length > 0 && <SurfaceCard title={allowed.length ? 'Some people cannot be changed' : leaving ? 'You cannot leave yet' : 'This change is not possible'}>
      <ul className="context-list">{refused.map(item => <li key={item.personId}><MemberName organizationId={id} id={item.personId} />{item.personId === you && ' · You'}{item.role && ` · ${item.role}`}
        <p>{memberChangeBlocks[item.blocked!]}</p></li>)}</ul>
      {own?.blocked === 'managers_required' && <p>{own.role === 'owner' ? <>Make another member administrator or owner first. <Link className="text-link inline-text-link" href={members}>Choose members</Link></>
        : 'Ask an owner to name someone in your place. If they do not, you can leave 14 days after you say here that you want to go.'}</p>}
      {allowed.length > 0 && <p><Link className="button button-secondary" href={memberChangeHref(id, { change, people: allowed.map(item => item.personId) })}>Continue without them</Link></p>}
    </SurfaceCard>}
    {own && own.role === 'administrator' && (own.blocked === 'managers_required' || data.leavesFrom) && <SurfaceCard title={data.leavesFrom ? 'You said that you are leaving' : 'Say that you are leaving'}>
      <p>{data.leavesFrom ? <>The owners and administrators see it. {own.blocked && <>Come back to this page from <LocalTime value={data.leavesFrom} /> to leave without a replacement.</>}</>
        : 'The owners and administrators see it at once. Until you go, you stay an administrator.'}</p>
      <ActionForm action={`${path}/members/leaving/action`} method="post" pendingLabel="Saving…">
        <input type="hidden" name="announce" value={data.leavesFrom ? 'no' : 'yes'} />
        <button className="button button-secondary" type="submit">{data.leavesFrom ? 'I am staying after all' : 'Say that I am leaving'}</button>
      </ActionForm>
    </SurfaceCard>}
    {allowed.length > 0 && <SurfaceCard title="What will change">
      <ul className="context-list">{allowed.map(item => <li key={item.personId}>
        <MemberName organizationId={id} id={item.personId} />{item.personId === you && ' · You'} · <strong>{item.role}</strong>{item.joinedAt && <> · Joined <LocalTime value={item.joinedAt} dateOnly /></>}
        <ul>{effects(item, data, item.personId === you).map(effect => <li key={effect}>{effect}</li>)}</ul>
      </li>)}</ul>
      {data.oneOwnerLeft && <p className="context-alert" role="note">This leaves one owner. {leaving ? 'They' : 'The organization'} will have at least 30 days to name a second one. After that it is frozen until there is one.</p>}
      <h3>What stays the same</h3>
      <ul>
        <li>{leaving ? 'You keep your' : 'They keep their'} AccessLobby account, and {leaving ? 'your' : 'their'} place in other organizations.</li>
        <li>{change === 'remove' ? 'Apps that do not belong to this organization decide themselves who may enter.' : 'Entry that was given in an app stays as it is.'}</li>
        <li>Each app keeps its own data and roles. {change === 'remove' ? leaving ? 'An app may take a little time to notice the change.' : 'Next you see, for each app, whether it has closed.' : 'Roles inside an app are set in that app.'}</li>
        {change === 'remove' && <li>The organization’s apps stay with the organization.</li>}
      </ul>
      {refused.length === 0 && <ActionForm action={`${path}/members/change/action`} method="post" className="context-form" pendingLabel={leaving ? 'Leaving…' : 'Saving changes…'}>
        <input type="hidden" name="change" value={change} />
        {allowed.map(item => <input key={item.personId} type="hidden" name="person" value={`${item.personId}:${item.role}`} />)}
        <div className="context-actions">
          <button className={`button ${change === 'remove' ? 'button-danger' : 'button-primary'}`} type="submit">{action}</button>
          <Link className="button button-secondary" href={members}>Cancel</Link>
        </div>
      </ActionForm>}
    </SurfaceCard>}
  </>, title, change === 'remove' || !allowed.length ? 'Nothing has changed yet. Check the effects, then confirm.' :
    `Nothing has changed yet. After you confirm, ${allowed.length === 1 ? 'this person becomes' : 'each person becomes'} ${roleNames[change]}.`);
}
