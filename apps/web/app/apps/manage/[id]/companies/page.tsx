import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { companyOfferNotices, companyOfferSuccess, parseCompanyOffers, type CompanyOffer } from '@/lib/company-offers';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Companies using this app', robots: { index: false, follow: false } };
const stateLabels: Record<CompanyOffer['state'], string> = { offered: 'Waiting for the company', confirmed: 'In use', declined: 'Declined',
  withdrawn: 'Withdrawn', expired: 'Offer expired', ended: 'Ended' };

/** INST-001: the app's team offers it to companies; each company then gives its own people access. */
export default async function CompanyOffersPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }> }) {
  const [{ id: source }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!lifecycleUuid(source)) notFound();
  const id = source.toLowerCase(), app = `/apps/manage/${id}`, page = `${app}/companies`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={page} />;
  let offers: CompanyOffer[] | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/installations`); status = response.status;
    if (response.ok) offers = parseCompanyOffers(await response.json(), id);
  } catch { /* Never show an unavailable list as empty. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={page} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={page} />;
  const back = <Link className="button button-secondary button-compact" href={app}>Back to the app</Link>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(companyOfferNotices, query.notice) ? query.notice : null;
  const success = notice !== null && companyOfferSuccess.includes(notice);
  const message = notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{companyOfferNotices[notice]}</p>;
  if (!offers) return <AppShell active="apps" title="Companies using this app" description="Give your app to a company’s staff." actions={back}>{message}
    <AvailabilityPanel title="The list could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} />
  </AppShell>;
  return <AppShell active="apps" title="Companies using this app" description="Give your app to a company’s staff." actions={back}>
    {message}
    <section className="context-grid">
      <SurfaceCard title="Offer to a company" id="offer">
        <ol>
          <li>Ask the company for its organization ID. Its owners see it on their organization page in AccessLobby.</li>
          <li>Send the offer. Their owners and administrators confirm it on their Apps page within 14 days, with their workspace reference in your app.</li>
          <li>They give their own people access. Your app asks AccessLobby before each change whether the person may do it
            (see <Link className="text-link" href="/developers/connect#company-access">If companies use your app</Link>).</li>
        </ol>
        <ActionForm className="context-form" action={`${page}/action`} method="post" pendingLabel="Sending offer…">
          <input type="hidden" name="intent" value="offer" />
          <label htmlFor="offer-organization">Company’s organization ID</label>
          <input id="offer-organization" name="organizationId" required autoComplete="off" spellCheck={false}
            pattern="\s*[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\s*" aria-describedby="offer-organization-help" />
          <small id="offer-organization-help">For example 1f2e3d4c-5b6a-4789-8abc-def012345678. Only an app that belongs to an organization can be offered.</small>
          <button className="button button-primary" type="submit">Send offer</button>
        </ActionForm>
      </SurfaceCard>
      <SurfaceCard title="Companies" id="companies">
        {offers.length === 0 ? <p>No company has this app yet.</p> :
          <ul className="context-list">{offers.map(item => <li key={item.id}>
            <div><strong>{item.organizationName}</strong> · <StatusBadge tone={item.state === 'confirmed' ? 'success' : item.state === 'offered' ? 'warning' : 'neutral'}>
              {stateLabels[item.state]}</StatusBadge><br />
              Offered <LocalTime value={item.offeredAt} />{item.state === 'offered' && <> · until <LocalTime value={item.expiresAt} /></>}
              {item.decidedAt && <> · Decided <LocalTime value={item.decidedAt} /></>}{item.endedAt && <> · Ended <LocalTime value={item.endedAt} /></>}</div>
            {(item.state === 'offered' || item.state === 'confirmed') && <ActionForm action={`${page}/action`} method="post"
              pendingLabel={item.state === 'offered' ? 'Withdrawing…' : 'Ending…'}>
              <input type="hidden" name="intent" value="end" /><input type="hidden" name="installationId" value={item.id} />
              <input type="hidden" name="revision" value={item.revision} />
              <button className="button button-secondary" type="submit" data-confirm={item.state === 'offered' ? `Withdraw the offer to ${item.organizationName}?`
                : `End ${item.organizationName}’s use of this app? Everyone there loses access through it at once.`}>
                {item.state === 'offered' ? 'Withdraw offer' : 'End for this company'}</button>
            </ActionForm>}
          </li>)}</ul>}
      </SurfaceCard>
    </section>
  </AppShell>;
}
