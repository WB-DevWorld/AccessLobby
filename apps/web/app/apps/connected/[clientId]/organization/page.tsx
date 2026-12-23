import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { connectionClientId } from '@/lib/account-connections';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { organizationChoiceApi, organizationChoiceNotices, organizationChoicePage, organizationChoiceStatus, parseOrganizationChoice,
  type OrganizationChoice } from '@/lib/organization-choice';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Choose an organization to share', robots: { index: false, follow: false } };

/** ORG-001: apps send people here to choose; people also reach it from Connected apps to change their mind. */
export default async function ChooseOrganization({ params, searchParams }: {
  params: Promise<{ clientId: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  const [{ clientId }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!connectionClientId(clientId)) notFound();
  const returnTo = organizationChoicePage(clientId);
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let choice: OrganizationChoice | null = null, status: number | undefined;
  try {
    const response = await identityApi(organizationChoiceApi(clientId)); status = response.status;
    if (response.ok) choice = parseOrganizationChoice(await response.json(), clientId);
  } catch { /* An outage must not read as "nothing shared". */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const title = 'Choose an organization to share';
  const back = <Link className="button button-secondary button-compact" href="/apps/connected">Connected apps</Link>;
  if (status === 404) return <AppShell active="apps" title={title} description="For an app you use." actions={back}>
    <AvailabilityPanel title="This app is not connected to you" description="Sign in to the app with AccessLobby first. Then you can choose what it sees." action={<Link className="button button-secondary" href="/apps">Browse apps</Link>} />
  </AppShell>;
  if (!choice) return <AppShell active="apps" title={title} description="For an app you use." actions={back}>
    <AvailabilityPanel title="Your choice could not be checked" description="Nothing was changed. Try again." action={<RetryButton />} />
  </AppShell>;
  const app = choice.applicationName ?? choice.clientId;
  const notice = typeof query.notice === 'string' && Object.hasOwn(organizationChoiceNotices, query.notice) ? organizationChoiceNotices[query.notice]! : null;
  return <AppShell active="apps" title={title} description={`For ${app}. It sees only the one you pick.`} actions={back}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    <SurfaceCard title={app}>
      <p>{organizationChoiceStatus(choice, app)}</p>
      {!choice.organizations.length && <p>You are not in an active organization, so there is nothing to choose from. <Link href="/contexts">See your organizations</Link></p>}
      <ActionForm key={choice.version} action="/apps/connected/organization/action" method="post" className="context-form">
        <input type="hidden" name="clientId" value={choice.clientId} /><input type="hidden" name="expectedVersion" value={String(choice.version)} />
        <fieldset className="choice-group organization-choice">
          <legend>Which organization may {app} see?</legend>
          {choice.organizations.map(item => <label key={item.id}>
            <input type="radio" name="organization" value={item.id} defaultChecked={item.id === choice.organizationId} required /> <span>{item.name} <small>({item.role})</small></span></label>)}
          <label><input type="radio" name="organization" value="none" defaultChecked={choice.state === 'none'} required /> None of them</label>
        </fieldset>
        {choice.truncated && <p>Showing your first 200 organizations by name.</p>}
        <button className="button button-primary" type="submit">Save choice</button>
      </ActionForm>
      {choice.launchUrl && choice.state !== 'not_chosen' && <p><a className="text-link" href={choice.launchUrl} rel="noreferrer">Go to {app}</a></p>}
      <details className="information-details"><summary>What does the app receive?</summary>
        <p>The organization’s name, its AccessLobby ID, its type if set, and your role in it. Once you choose, {app} does not receive a list of members or learn that you belong to any other organization.</p>
        <p>Sharing an organization does not give you entry or permissions in {app}. If you change your choice, {app} sees the new one the next time it checks. It may keep what it already received.</p>
      </details>
    </SurfaceCard>
  </AppShell>;
}
