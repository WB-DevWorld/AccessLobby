import { notFound, redirect } from 'next/navigation';
import { AccountAccessState } from '@/components/ui';
import { openApplicationPage } from '@/lib/account-links';
import { applicationLaunchLink } from '@/lib/application-launch';
import { appClientId } from '@/lib/application-support';
import { parseAvailableApplications, type AvailableApplication } from '@/lib/applications';
import { identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Open an app', robots: { index: false, follow: false } };

/** Back to the app that opened the account list (ACC-001), at its registered entry and only when this
 * person may open it. Otherwise their own app list, which says what they can do. */
export default async function OpenApplication({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  if (!appClientId(clientId)) notFound();
  const returnTo = openApplicationPage(clientId);
  let applications: AvailableApplication[] | null = null, status: number | undefined;
  try {
    const response = await identityApi('/v1/applications/visible'); status = response.status;
    if (response.status === 200) applications = parseAvailableApplications(await response.json());
  } catch (error) { if (error instanceof Error && error.message === 'signed_out') status = 401; }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  if (!applications) return <AccountAccessState result={{ state: 'unavailable' }} />;
  const app = applications.find(item => item.clientId === clientId);
  redirect((app && applicationLaunchLink(app)) ?? '/apps');
}
