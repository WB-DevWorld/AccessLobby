import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { readAccountTerms } from '@/lib/account-terms';
import { getCurrentIdentity } from '@/lib/current-identity';
import { accountTermsNotices, termsPage } from '@/lib/terms-acceptance';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Terms you agreed to', robots: { index: false, follow: false } };
const page = (href: string, text: string) => <a className="text-link" href={href} target="_blank" rel="noopener">{text} <span aria-hidden="true">↗</span><span className="sr-only"> (opens in a new tab)</span></a>;

export default async function TermsPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  // Independent reads start together (api-style rule 3).
  const termsRead = readAccountTerms();
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={termsPage} />;
  const [terms, query] = await Promise.all([termsRead, searchParams]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(accountTermsNotices, query.notice) ? accountTermsNotices[query.notice] : null;
  const current = terms?.current, earlier = terms?.accepted.filter(item => item.version !== current?.version) ?? [];
  return <AppShell active="identity" title="Terms of service" description="The terms for your AccessLobby account, and what you agreed to." personStatus={identity.person.status}>
    {notice && <p className="context-alert" role={notice.role}>{notice.text}</p>}
    {!terms ? <AvailabilityPanel title="The terms could not be checked" description="We do not know right now whether you agreed to the newest version. Try again." action={<RetryButton />} />
      : !current ? <SurfaceCard className="terms-card" title="Nothing to agree to"><p>AccessLobby is not asking you to agree to anything right now. If that changes, you will see it when you open your account.</p></SurfaceCard>
      : <SurfaceCard className="terms-card" title={`Version ${current.version}`}>
        <p>{terms.acceptedAt ? <StatusBadge>Agreed</StatusBadge> : <StatusBadge tone="warning">Waiting for your answer</StatusBadge>}</p>
        <h3>What is new</h3>
        <p>{current.changes}</p>
        <dl className="data-list">
          <DataRow label="Terms">{page(current.termsUrl, 'Read the terms of service')}</DataRow>
          <DataRow label="Privacy">{page(current.privacyUrl, 'Read the privacy notice')}</DataRow>
          <DataRow label="Published"><LocalTime value={current.publishedAt} dateOnly /></DataRow>
          {terms.acceptedAt && <DataRow label="You agreed"><LocalTime value={terms.acceptedAt} /></DataRow>}
        </dl>
        {!terms.acceptedAt && <>
          <ActionForm action={`${termsPage}/action`} method="post" className="context-form" pendingLabel="Recording…">
            <input type="hidden" name="version" value={current.version} />
            <button className="button button-primary" type="submit">I agree to these terms</button>
          </ActionForm>
          <p>We record the version and the date. If you do not agree, you can <Link className="text-link inline-text-link" href="/identity#your-data">ask us to delete your account</Link>.</p>
        </>}
      </SurfaceCard>}
    {earlier.length > 0 && <SurfaceCard className="terms-card" title="Earlier versions you agreed to">
      <dl className="data-list">{earlier.map(item => <DataRow key={item.version} label={`Version ${item.version}`}><LocalTime value={item.acceptedAt} dateOnly /> · {page(item.termsUrl, 'Page at that time')}</DataRow>)}</dl>
    </SurfaceCard>}
  </AppShell>;
}
