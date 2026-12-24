import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, StatusBadge } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { directoryNotices, parseDirectorySetting } from '@/lib/platform-governance-action';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';
export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Directory · AccessLobby' };

/** DIR-001: whether people can read the directory without signing in. */
export default async function DirectorySettingPage({ searchParams }: { searchParams: Promise<{ notice?: string | string[] }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/directory" context={context} />;
  const [{ notice: key }, setting] = await Promise.all([searchParams, getAdminData('/v1/admin/directory', parseDirectorySetting)]);
  const notice = typeof key === 'string' && Object.hasOwn(directoryNotices, key) ? key : null;
  const saved = notice !== null && ['opened', 'closed', 'unchanged'].includes(notice);
  const canManage = context.access.capabilities.manageRegistration === true;
  return <AdminFrame active="directory" title="Directory" description="Who can read the list of apps and organizations whose owners chose to list them.">
    {notice && <div className={`context-alert${saved ? ' context-success' : ''}`} role={saved ? 'status' : 'alert'}>
      <p>{directoryNotices[notice]}</p>{notice === 'operator_step_up_required' && <OperatorVerificationAction />}</div>}
    {!setting ? <AvailabilityPanel title="The directory setting could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} /> : <>
      <dl className="admin-detail">
        <div><dt>Who can see it now</dt><dd><StatusBadge tone={setting.openToEveryone ? 'success' : 'neutral'}>{setting.openToEveryone ? 'Everyone' : 'Signed-in people only'}</StatusBadge></dd></div>
        <div><dt>Last changed</dt><dd>{setting.changedAt ? <><AdminDate value={setting.changedAt} /> · {setting.reference}</> : 'Never (open to everyone by default)'}</dd></div>
      </dl>
      <p>This changes who can read the <Link className="text-link" href="/directory" prefetch={false}>directory</Link>. It never lists an app or organization: only its owner can do that. To take an organization’s listing down, open its record under <Link className="text-link" href="/admin/organizations">Organizations</Link>. While the directory is closed to visitors, people who are not signed in are asked to sign in and are not told what is listed.</p>
      {canManage ? <ActionForm key={setting.version} className="context-form" action="/admin/directory/action" method="post" pendingLabel="Saving directory setting…">
        <input type="hidden" name="expectedVersion" value={setting.version} />
        <label htmlFor="directory-reference">Change reference</label>
        <input id="directory-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="directory-reference-help" />
        <small id="directory-reference-help">A short note for the operator history, without spaces. Needs a fresh second sign-in step.</small>
        <div className="context-actions">{setting.openToEveryone
          ? <button className="button button-danger" type="submit" name="openToEveryone" value="false" data-confirm="Hide the directory from people who are not signed in?">Hide from visitors</button>
          : <button className="button button-primary" type="submit" name="openToEveryone" value="true" data-confirm="Show the directory to everyone, without signing in?">Show to everyone</button>}</div>
      </ActionForm> : <p>Only a platform owner, platform administrator or application operator can change this.</p>}
    </>}
  </AdminFrame>;
}
