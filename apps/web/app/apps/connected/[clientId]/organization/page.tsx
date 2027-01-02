import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { OrganizationCreateForm } from '@/components/organization-profile';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { connectionClientId } from '@/lib/account-connections';
import { contextError } from '@/lib/context-errors';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { currentPersonName } from '@/lib/current-name';
import { newOrganization, organizationChoiceApi, organizationChoiceNotices, organizationChoicePage, organizationChoiceStatus, parseOrganizationChoice,
  suggestedOrganizationType, type OrganizationChoice } from '@/lib/organization-choice';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Choose an organization to share', robots: { index: false, follow: false } };

/** ORG-001: apps send people here to choose; people also reach it from Connected apps to change their mind.
 * ORG-005: someone without an organization makes one here, decides whether to share it, and goes back to the app. */
export default async function ChooseOrganization({ params, searchParams }: {
  params: Promise<{ clientId: string }>; searchParams: Promise<Record<'notice' | 'type' | 'created' | 'error', string | string[] | undefined>> }) {
  const [{ clientId }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!connectionClientId(clientId)) notFound();
  const suggestedType = suggestedOrganizationType(query.type), returnTo = organizationChoicePage(clientId, suggestedType);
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
  const error = typeof query.error === 'string' ? contextError(query.error) : null;
  const created = newOrganization(choice, query.created), saved = !!notice?.good && choice.state !== 'not_chosen';
  // Nothing to choose from yet, and the person has not said "none": making one comes first.
  const first = !choice.organizations.length && choice.state !== 'none';
  const create = <OrganizationCreateForm suggestedName={await currentPersonName()} clientId={choice.clientId} suggestedType={suggestedType} />;
  const answered = <><input type="hidden" name="clientId" value={choice.clientId} /><input type="hidden" name="expectedVersion" value={String(choice.version)} /></>;
  const leave = (label: string) => choice.launchUrl && <p><a className="text-link" href={choice.launchUrl} rel="noreferrer">{label} to {app}</a></p>;
  const received = <details className="information-details"><summary>What does the app receive?</summary>
    <p>The organization’s name, its AccessLobby ID, its type if set, and your role in it. Once you choose, {app} does not receive a list of members or learn that you belong to any other organization.</p>
    <p>Sharing an organization does not give you entry or permissions in {app}. If you change your choice, {app} sees the new one the next time it checks. It may keep what it already received.</p>
  </details>;
  return <AppShell active="apps" title={title} description={`For ${app}. It sees only the one you pick.`} actions={back}>
    {error && <p className="context-alert" role="alert">{error}</p>}
    {notice && <p className={`context-alert${notice.good ? ' context-success' : ''}`} role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    {created && <p className="context-alert context-success" role="status">{created.name} is created and you are its owner. Now choose whether {app} may see it.</p>}
    {first ? <SurfaceCard title="Create an organization">
      <p>{choice.state === 'ended' ? organizationChoiceStatus(choice, app) : `You have no organization yet. Do you use ${app} for a business or another group? Create one here.`}</p>
      <p>You become its first owner. Next, you choose whether {app} may see it.</p>
      {create}
      {leave('Not now, go back')}
      <details className="information-details"><summary>Share no organization with this app</summary>
        <p>{app} then knows that you chose none. You can change this at any time under Connected apps.</p>
        <ActionForm key={choice.version} action="/apps/connected/organization/action" method="post" className="context-form">
          {answered}<input type="hidden" name="organization" value="none" />
          <button className="button button-secondary" type="submit">Share none</button>
        </ActionForm>
      </details>
      {received}
    </SurfaceCard> : <SurfaceCard title={app}>
      <p>{organizationChoiceStatus(choice, app)}</p>
      {saved && choice.launchUrl && <p><a className="button button-primary" href={choice.launchUrl} rel="noreferrer">Return to {app}</a></p>}
      <ActionForm key={`${choice.version}-${created?.id ?? ''}`} action="/apps/connected/organization/action" method="post" className="context-form">
        {answered}
        <fieldset className="choice-group organization-choice">
          <legend>Which organization may {app} see?</legend>
          {choice.organizations.map(item => <label key={item.id}>
            <input type="radio" name="organization" value={item.id} defaultChecked={item.id === (created?.id ?? choice.organizationId)} required /> <span>{item.name} <small>({item.role})</small></span></label>)}
          <label><input type="radio" name="organization" value="none" defaultChecked={!created && choice.state === 'none'} required /> None of them</label>
        </fieldset>
        {choice.truncated && <p>Showing your first 200 organizations by name.</p>}
        <button className={`button ${saved ? 'button-secondary' : 'button-primary'}`} type="submit">Save choice</button>
      </ActionForm>
      {!saved && leave(choice.state === 'not_chosen' ? 'Not now, go back' : 'Go')}
      <details className="information-details" open={!!error}><summary>Create a new organization</summary>
        <p>You become its first owner. Next, you choose whether {app} may see it.</p>
        {create}
      </details>
      {received}
    </SurfaceCard>}
  </AppShell>;
}
