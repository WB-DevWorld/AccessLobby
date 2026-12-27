import { notFound, redirect } from 'next/navigation';
import { AccountAccessState } from '@/components/ui';
import { openApplicationPage } from '@/lib/account-links';
import { appClientId } from '@/lib/application-support';
import { identityApi } from '@/lib/current-identity';
import { parseEntryRequest, returnToApplication, type EntryRequest } from '@/lib/entry-requests';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Open an app', robots: { index: false, follow: false } };

/** Back to the app that opened the account list (ACC-001), at its registered entry and only when this
 * person may open it. Otherwise the page that says why not. An app that is not active leads to their own app list. */
export default async function OpenApplication({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  if (!appClientId(clientId)) notFound();
  const returnTo = openApplicationPage(clientId);
  let data: EntryRequest | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/entry-requests/${clientId}`); status = response.status;
    if (response.status === 200) data = parseEntryRequest(await response.json(), clientId);
  } catch (error) { if (error instanceof Error && error.message === 'signed_out') status = 401; }
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  if (status === 404) redirect('/apps');
  if (!data) return <AccountAccessState result={{ state: 'unavailable' }} />;
  redirect(returnToApplication(data));
}
