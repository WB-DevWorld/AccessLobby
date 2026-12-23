import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { outsideAppsEnabled, parseSharingScreen, sharingAppId, sharingContinue, sharingNotices, sharingPath, sharingPurpose, sharingStatus, type SharingScreen } from '@/lib/sharing-permissions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Permission request', robots: { index: false, follow: false } };

/** The words come from AccessLobby's API and are shown exactly: they are what the record keeps. */
export default async function PermissionPage({ params, searchParams }: {
  params: Promise<{ applicationId: string; purposeCode: string }>; searchParams: Promise<{ notice?: string | string[]; continue?: string | string[] }> }) {
  if (!outsideAppsEnabled()) notFound();
  const [{ applicationId, purposeCode }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!sharingAppId(applicationId) || !sharingPurpose(purposeCode)) notFound();
  const resume = sharingContinue(query.continue) ? query.continue : null;
  const returnTo = `${sharingPath}/${applicationId}/${purposeCode}${resume ? `?continue=${resume}` : ''}`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let screen: SharingScreen | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/sharing-permissions/${applicationId}/${purposeCode}`); status = response.status;
    if (response.ok) screen = parseSharingScreen(await response.json(), applicationId, purposeCode);
  } catch { /* An outage must not read as a missing request. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={sharingPath}>What you share</Link>;
  if (!screen) return <AppShell active="apps" title="Permission request" description="What an outside company asks for." actions={back}>
    <AvailabilityPanel title="This request could not be checked" description="Nothing is shared. Try again." action={<RetryButton />} />
  </AppShell>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(sharingNotices, query.notice) ? sharingNotices[query.notice]! : null;
  const now = screen.state === 'not_asked' ? null : sharingStatus(screen.state);
  const items = [{ key: 'name', label: 'your name', need: screen.name }, { key: 'email', label: 'your email address', need: screen.email }] as const;
  const blocked = screen.work === 'needed' && !screen.organizations.length;
  return <AppShell active="apps" title={`${screen.company} asks for your permission`} description={`For ${screen.app}. You decide, and you can change your mind.`} actions={back}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    <SurfaceCard title="The request">
      {now && <><StatusBadge tone={now.tone}>{now.label}</StatusBadge><p>{now.detail}</p></>}
      <div className="permission-wording" lang={screen.language}>{screen.wording.split('\n').map(line => <p key={line}>{line}</p>)}</div>
      <p><a className="text-link" href={screen.privacyNoticeUrl} target="_blank" rel="noopener noreferrer">Read {screen.company}’s privacy notice (opens a new tab)</a></p>
      <ActionForm action={`${sharingPath}/action`} method="post" className="context-form">
        <input type="hidden" name="applicationId" value={applicationId} /><input type="hidden" name="purposeCode" value={purposeCode} />
        <input type="hidden" name="requestId" value={screen.requestId} /><input type="hidden" name="wordingHash" value={screen.wordingHash} />
        {resume && <input type="hidden" name="continue" value={resume} />}
        {items.map(item => item.need === 'needed' ? <div key={item.key}><input type="hidden" name={item.key} value="yes" /><p>“Allow” includes {item.label}, because the app needs it.</p></div> :
          item.need === 'optional' ? <label key={item.key} htmlFor={`share-${item.key}`} className="recorded-session-confirm">
            <input id={`share-${item.key}`} type="checkbox" name={item.key} value="yes" /> Also share {item.label} (optional)</label> : null)}
        {screen.work !== 'none' && (screen.organizations.length ? <><label htmlFor="share-organization">Organization to share {screen.work === 'needed' ? '(needed)' : '(optional)'}</label>
          <select id="share-organization" name="organizationId" defaultValue="" required={screen.work === 'needed'}><option value="">{screen.work === 'needed' ? 'Choose one' : 'None'}</option>
            {screen.organizations.map(item => <option key={item.id} value={item.id}>{item.name} (you are {item.role === 'member' ? 'a member' : `an ${item.role}`})</option>)}</select></> :
          <p>No organization of yours allows this app to receive work details.{screen.work === 'needed' ? ' You cannot use it until an owner or administrator allows it.' : ''}</p>)}
        <div className="permission-choices">
          {!blocked && <button className="button button-secondary" type="submit" name="choice" value="allowed">Allow</button>}
          <button className="button button-secondary" type="submit" name="choice" value="refused" formNoValidate>Don’t allow</button>
        </div>
      </ActionForm>
    </SurfaceCard>
  </AppShell>;
}
