import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { accountResponsibilitiesPath, operatorRoleLabels, parseAccountResponsibilities, responsibleAppStatus,
  type AccountResponsibilities } from '@/lib/account-responsibilities';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'My responsibilities', robots: { index: false, follow: false } };
const path = '/identity/responsibilities';

export default async function MyResponsibilities() {
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  let data: AccountResponsibilities | null = null, status: number | undefined;
  try {
    const response = await identityApi(accountResponsibilitiesPath); status = response.status;
    if (response.status === 200) data = parseAccountResponsibilities(await response.json());
  } catch { /* An unavailable list must never look like an empty one. */ }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={path} />;
  const none = data && !data.organizations.length && !data.applications.length && !data.operatorRoles.length;
  return <AppShell active="identity" title="My responsibilities" description="Organizations and apps you look after in AccessLobby.">
    <p>Check this list before you leave an organization or ask for your account to be deleted. It does not include roles you hold inside an app. Each app keeps its own.</p>
    {!data ? <AvailabilityPanel title="Your responsibilities could not be checked" description="This does not mean you have none. Try again." action={<RetryButton />} /> :
      none ? <AvailabilityPanel title="Nothing here depends on you" description="You do not own or manage an organization or an app in AccessLobby." /> : <>
        {data.organizations.length > 0 && <section aria-labelledby="responsible-organizations">
          <h2 id="responsible-organizations">Organizations</h2>
          <div className="context-grid">{data.organizations.map(item => <SurfaceCard title={item.name} key={item.id}>
            {item.soleOwner && <p className="context-alert">You are the only owner. Make someone else an owner before you leave or delete your account.</p>}
            <dl><DataRow label="Your role">{item.role === 'owner' ? 'Owner' : 'Administrator'}</DataRow>
              <DataRow label="Apps it owns">{item.applicationCount === 0 ? 'None' : item.applicationCount}</DataRow></dl>
            <Link className="text-link" href={`/organizations/${item.id}`} aria-label={`Open organization → ${item.name}`}>Open organization →</Link>
          </SurfaceCard>)}</div>
        </section>}
        {data.applications.length > 0 && <section aria-labelledby="responsible-apps">
          <h2 id="responsible-apps">Apps registered to you</h2>
          <p>Only you manage these. To share the work, hand an app to an organization from its page.</p>
          <div className="context-grid">{data.applications.map(item => <SurfaceCard title={item.name} key={item.id}>
            <dl><DataRow label="Status">{responsibleAppStatus[item.status]}</DataRow></dl>
            <Link className="text-link" href={`/apps/manage/${item.id}`} aria-label={`Manage app → ${item.name}`}>Manage app →</Link>
          </SurfaceCard>)}</div>
        </section>}
        {data.operatorRoles.length > 0 && <section aria-labelledby="responsible-operator">
          <h2 id="responsible-operator">AccessLobby operator roles</h2>
          <SurfaceCard><ul>{data.operatorRoles.map(role => <li key={role}>{operatorRoleLabels[role]}</li>)}</ul>
            <p>Ask a platform administrator to end a role you no longer need.</p></SurfaceCard>
        </section>}
        {data.truncated && <p>This list shows the first 100 organizations and the first 100 apps.</p>}
      </>}
    <div className="context-actions"><Link className="text-link" href="/identity">Your identity</Link><Link className="text-link" href="/contexts">Personal &amp; organizations</Link></div>
  </AppShell>;
}
