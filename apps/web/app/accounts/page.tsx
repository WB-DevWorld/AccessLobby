import Link from 'next/link';
import { cookies } from 'next/headers';
import { AccountGuard } from '@/components/account-guard';
import { ActionForm } from '@/components/action-form';
import { ThemeToggle } from '@/components/theme-toggle';
import { BrandMark, SkipLink } from '@/components/ui';
import { accountMergeEnabled, accountMergePage } from '@/lib/account-merge';
import { switchReturn } from '@/lib/account-links';
import { appClientId } from '@/lib/application-support';
import { getCurrentAccessToken } from '@/lib/current-identity';
import { accountFromToken, readRememberedAccounts, rememberedAccountsCookie, type RememberedAccount } from '@/lib/remembered-accounts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your accounts', robots: { index: false, follow: false } };

const notices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  not_switched: { text: 'The switch did not happen. You are still signed in as before. Try again in a moment.', role: 'alert' },
  not_remembered: { text: 'That account is no longer on this list. Choose “Use another account”.', role: 'alert' },
  forgotten: { text: 'Removed from this browser. The account itself did not change.', role: 'status' },
};

function Who({ account }: { account: RememberedAccount }) {
  return <><span className="app-monogram" aria-hidden="true">{(account.name ?? account.email).slice(0, 1).toUpperCase()}</span>
    <span className="account-who"><strong>{account.name ?? account.email}</strong>{account.name && <small>{account.email}</small>}</span></>;
}

/** ACC-001: the accounts used in this browser. It reads only this browser's own cookies. */
export default async function Accounts({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const [remembered, token] = await Promise.all([
    cookies().then(jar => readRememberedAccounts(jar.get(rememberedAccountsCookie())?.value)), getCurrentAccessToken().catch(() => null)]);
  const current = accountFromToken(token), others = remembered.filter(item => item.handle !== current?.handle);
  const client = appClientId(query.client_id) ? query.client_id as string : null, returnTo = client ? null : switchReturn(query.returnTo);
  const notice = typeof query.notice === 'string' && Object.hasOwn(notices, query.notice) ? notices[query.notice]! : null;
  const destination = <>{client && <input type="hidden" name="client_id" value={client} />}{returnTo && <input type="hidden" name="returnTo" value={returnTo} />}</>;
  return <div className="state-page">
    <SkipLink />
    <header className="state-page-header"><Link prefetch={false} href={current ? '/account' : '/'} aria-label="AccessLobby home"><BrandMark /></Link><ThemeToggle /></header>
    <main className="state-panel switch-panel accounts-panel" id="main-content">
      <h1>{current ? 'Switch account' : 'Choose an account'}</h1>
      {notice && <p className="context-alert" role={notice.role}>{notice.text}</p>}
      {current && <><div className="account-current"><Who account={current} /><span className="account-state">Signed in</span></div>
        <p className="accounts-effect">Switching signs {current.name ?? current.email} out of AccessLobby and connected apps in this browser. Save your work in those apps first.</p></>}
      {!current && !others.length && <p>No accounts are remembered in this browser.</p>}
      <ul className="account-list">
        {others.map(account => <li key={account.handle}>
          <ActionForm action="/auth/switch" method="post" pendingLabel="Switching…" className="account-choose">{destination}
            <button type="submit" name="account" value={account.handle}><Who account={account} /></button></ActionForm>
          <ActionForm action="/accounts/forget" method="post" pendingLabel="Removing…">
            <button className="account-remove" type="submit" name="account" value={account.handle} aria-label={`Remove ${account.email} from this browser`}>Remove</button></ActionForm>
        </li>)}
        <li><ActionForm action="/auth/switch" method="post" pendingLabel="Opening sign-in…" className="account-choose">{destination}
          <button type="submit" name="account" value="other"><span className="app-monogram" aria-hidden="true">+</span><span className="account-who"><strong>Use another account</strong></span></button></ActionForm></li>
      </ul>
      {others.length > 1 && <ActionForm action="/accounts/forget" method="post" pendingLabel="Removing…">
        <button className="account-remove" type="submit" name="account" value="others">Remove all {current ? 'other ' : ''}accounts from this list</button></ActionForm>}
      <p className="accounts-note">This browser keeps the name and email of up to 5 accounts for 30 days, never a password.</p>
      {current && accountMergeEnabled() && <p className="accounts-note">Both accounts yours? <Link prefetch={false} className="text-link inline-text-link" href={accountMergePage}>Join them into one</Link></p>}
      {current && <div className="state-actions"><Link prefetch={false} className="text-link" href={returnTo ?? '/account'}>Stay signed in</Link><Link prefetch={false} className="text-link" href="/sign-out">Sign out</Link></div>}
    </main>
    <AccountGuard handle={current?.handle ?? null} />
  </div>;
}
