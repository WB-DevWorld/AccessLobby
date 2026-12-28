import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { ThemeToggle } from '@/components/theme-toggle';
import { BrandMark, SkipLink } from '@/components/ui';
import { closedAccountPage } from '@/lib/account-merge';
import { accountLoginHref } from '@/lib/auth-return';
import { readMergeView } from '@/lib/merge-view';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'This account was joined', robots: { index: false, follow: false } };

const notices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  undone: { text: 'Undone. This account can be used again.', role: 'status' },
  undone_partly: { text: 'Undone. This account can be used again. Some things did not come back, because they changed after the accounts were joined.', role: 'status' },
  expired: { text: 'This page is open for 10 minutes after you sign in. Sign in again to this account to come back here.', role: 'alert' },
  closed: { text: 'This can no longer be undone here. Get help if you need this account back.', role: 'alert' },
  unavailable: { text: 'We could not confirm the result. Sign in again to see whether this account is open.', role: 'alert' },
};

/** MRG-001: the one page an account can still reach after it was joined into another. It holds no session. */
export default async function ClosedAccount({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const [query, view] = await Promise.all([searchParams, readMergeView()]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(notices, query.notice) ? notices[query.notice]! : null;
  const merge = view?.kind === 'closed' && !notice ? view : null;
  // Document navigation: an OIDC start is never prefetched by the client router.
  const signIn = <a className={`button ${merge ? 'button-secondary' : 'button-primary'}`} href={accountLoginHref('/account', true)}>{merge ? 'Sign in to the other account' : 'Sign in'}</a>;
  return <div className="state-page">
    <SkipLink />
    <header className="state-page-header"><Link prefetch={false} href="/" aria-label="AccessLobby home"><BrandMark /></Link><ThemeToggle /></header>
    <main className="state-panel" id="main-content">
      <h1>{notice?.role === 'status' ? 'Your account is open again' : 'This account was joined with another one'}</h1>
      {notice && <p className="context-alert" role={notice.role}>{notice.text}</p>}
      {merge ? <>
        <p>On <LocalTime value={merge.mergedAt} dateOnly /> it was joined with {merge.otherEmail ? <strong>{merge.otherEmail}</strong> : 'your other account'}. Use that account from now on.</p>
        <p>If this was not what you wanted, undo it before <strong><LocalTime value={merge.undoUntil} /></strong>. After that, this account is deleted.</p>
        <ActionForm action={`${closedAccountPage}/action`} method="post" className="context-form" pendingLabel="Undoing…"
          confirmMessage="Open this account again? Organizations, apps and favourites that moved come back here, unless they changed since.">
          <input type="hidden" name="intent" value="undo" />
          <button className="button button-danger" type="submit">Undo and open this account</button>
        </ActionForm>
      </> : !notice && <p>Sign in to this account to see what you can still do.</p>}
      <div className="state-actions">{signIn}<Link prefetch={false} className="text-link" href="/help#support">Get help</Link></div>
    </main>
  </div>;
}
