import Link from 'next/link';
import type { ReactNode } from 'react';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { accountMergeNotices, accountMergePage, accountMergePath, parseAccountMerge, stopReasons, type AccountMerge, type AccountMergeState, type MergeOverview } from '@/lib/account-merge';
import { accountLoginHref } from '@/lib/auth-return';
import { getCurrentAccessToken, getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { readMergeView } from '@/lib/merge-view';
import { accountFromToken } from '@/lib/remembered-accounts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Join two accounts', robots: { index: false, follow: false } };
const action = `${accountMergePage}/action`;

async function readMerge(): Promise<AccountMergeState | null> {
  try {
    const response = await identityApi(accountMergePath);
    return response.status === 200 ? parseAccountMerge(await response.json()) : null;
  } catch { return null; }
}

function Step({ intent, mergeId, label, pending, tone, confirm }: { intent: 'start' | 'join' | 'stop' | 'undo'; mergeId?: string; label: string; pending: string; tone: 'primary' | 'secondary' | 'danger'; confirm?: string }) {
  return <ActionForm action={action} method="post" className="context-form" pendingLabel={pending} confirmMessage={confirm}>
    <input type="hidden" name="intent" value={intent} />{mergeId && <input type="hidden" name="mergeId" value={mergeId} />}
    <button className={`button button-${tone}`} type="submit">{label}</button>
  </ActionForm>;
}
/** Document navigation: an OIDC start is never prefetched by the client router. */
const SignInAgain = () => <a className="button button-primary" href={accountLoginHref(accountMergePage, true)}>Sign in again</a>;

const roleNote = (item: MergeOverview['organizations'][number]) => item.keptRole === null ? `You keep your role there: ${item.role}.`
  : item.higherRole === 'needs_owner' ? `Both accounts are there. The account that stays keeps its role (${item.keptRole}), unless another owner agrees to ${item.role}.`
    : item.higherRole ? `Both accounts are there. The account that stays becomes ${item.role}.` : `Both accounts are there. The account that stays keeps its role: ${item.keptRole}.`;

function Moves({ data }: { data: MergeOverview }) {
  return <>
    <h3>What moves</h3>
    {data.organizations.length > 0 && <ul className="context-list">{data.organizations.map(item => <li key={item.id}><div><strong>{item.name}</strong><br />{roleNote(item)}</div></li>)}</ul>}
    {data.ownedApps.length > 0 && <p>Apps you registered in your own name: {data.ownedApps.map(item => item.name).join(', ')}. List them in the directory again afterwards.</p>}
    <p>{data.organizations.length || data.ownedApps.length ? 'Your favourites and app groups move too.' : 'Your favourites and app groups. This account belongs to no organization and has no apps of its own.'}</p>
  </>;
}
const staysBehind = 'Orders, messages, files and anything else kept inside an app stay with the old account. AccessLobby cannot move them.';
const appName = (app: MergeOverview['apps'][number]) => app.name ?? app.clientId;

function Ended({ merge }: { merge: AccountMerge }): ReactNode {
  if (merge.status === 'finished') return <SurfaceCard title="Your accounts are joined"><p>{merge.closing === 'other' ? 'The other account was closed for good.' : 'This was completed.'} You can no longer undo it.</p></SurfaceCard>;
  if (merge.status === 'undone') return <SurfaceCard title="Last time"><p>You joined two accounts, and it was undone{merge.endedAt && <> on <LocalTime value={merge.endedAt} dateOnly /></>}. Both accounts can be used.</p></SurfaceCard>;
  if (merge.status === 'stopped') return <SurfaceCard title="Last time"><p>Joining your accounts was stopped{merge.endedAt && <> on <LocalTime value={merge.endedAt} /></>}. {stopReasons[merge.endReason!]} Both accounts stayed as they were.</p></SurfaceCard>;
  return null;
}

/** MRG-001: a person joins two accounts of their own. One step is on the page at a time. */
export default async function JoinAccounts({ searchParams }: { searchParams: Promise<{ notice?: string; close?: string }> }) {
  // Independent reads start together (api-style rule 3).
  const mergeRead = readMerge(), viewRead = readMergeView(), tokenRead = getCurrentAccessToken().catch(() => null);
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={accountMergePage} />;
  const [state, view, token, query] = await Promise.all([mergeRead, viewRead, tokenRead, searchParams]);
  const notice = typeof query.notice === 'string' && Object.hasOwn(accountMergeNotices, query.notice) ? accountMergeNotices[query.notice] : null;
  const here = accountFromToken(token)?.email ?? 'this account', merge = state?.merge ?? null, there = merge?.otherEmail ?? 'your other account';
  const code = view?.kind === 'code' ? view : null, close = query.close === 'this' || query.close === 'other' ? query.close : null;

  const body = (): ReactNode => {
    if (!state) return <AvailabilityPanel title="Your accounts could not be checked" description="We do not know right now whether you are joining accounts. Nothing was changed by opening this page." action={<RetryButton />} />;
    const policy = state.policy;
    if (merge?.status === 'waiting') {
      const closing = merge.closing === 'this' ? here : there, staying = merge.closing === 'this' ? there : here;
      return <section className="context-grid">
        <SurfaceCard title="Your accounts will be joined">
          <dl><DataRow label="Closes">{closing}</DataRow><DataRow label="Stays">{staying}</DataRow>
            <DataRow label="Earliest">{merge.waitEndsAt && <LocalTime value={merge.waitEndsAt} />}</DataRow></dl>
          <p>We write to both email addresses. The {policy.objectDays} days start when both messages are sent. Until then, both accounts work as usual.</p>
          <p>If you did not ask for this, stop it and change your password.</p>
          <Step intent="stop" mergeId={merge.id} label="Stop" pending="Stopping…" tone="danger" confirm="Stop joining these accounts? Both stay as they are." />
        </SurfaceCard>
        <SurfaceCard title="Until then">
          {merge.moving.apps.length > 0 && <><h3>Download your files</h3>
            <p>Do this before {closing} closes. Sign in to these apps with it and download what you want to keep: {merge.moving.apps.map(appName).join(', ')}. When the account is deleted, an app may delete what is left there.</p></>}
          <Moves data={merge.moving} />
          <h3>What would stop it</h3>
          <p>Using {closing} in a new app, or joining a new organization with it, stops this so that you can look again. So does an owner of one of its organizations.</p>
        </SurfaceCard>
      </section>;
    }
    if (merge?.status === 'merged') return <section className="context-grid">
      <SurfaceCard title="Your accounts are joined">
        <p>You now use <strong>{here}</strong>. The other account, {there}, can no longer be used in AccessLobby or its apps.</p>
        <p>You can undo this until <strong>{merge.undoUntil && <LocalTime value={merge.undoUntil} />}</strong>. After that, the old account is deleted.</p>
        {state.recentSignIn ? <Step intent="undo" mergeId={merge.id} label="Undo" pending="Undoing…" tone="danger" confirm="Undo? The other account opens again, and what moved goes back to it unless it changed since." />
          : <><p>To undo it, sign in again first.</p><SignInAgain /></>}
      </SurfaceCard>
      <SurfaceCard title="Check these"><ul className="recovery-steps"><li>Your <Link className="text-link inline-text-link" href="/contexts">organizations</Link> and your role in each.</li>
        <li>Apps you registered: list them in the <Link className="text-link inline-text-link" href="/apps/manage">directory</Link> again.</li>
        <li>Access that a colleague lent to the old account ended. Ask for it again if you need it.</li></ul></SurfaceCard>
    </section>;
    if (merge?.status === 'joined') {
      const chosen = close && (close === 'this' ? merge.closeThis : merge.closeOther), closing = close === 'this' ? here : there, staying = close === 'this' ? there : here;
      return <><section className="context-grid">
        <SurfaceCard title="Step 3: choose the account that stays">
          <p>Both accounts are yours. Finish before <LocalTime value={merge.proofEndsAt} />.</p>
          <form method="get" action={accountMergePage} className="context-form">
            <fieldset className="choice-group"><legend>Which account do you want to keep?</legend>
              <label><input type="radio" name="close" value="other" defaultChecked={close === 'other'} required /><span>{here} <small>(signed in now)</small></span></label>
              <label><input type="radio" name="close" value="this" defaultChecked={close === 'this'} required /><span>{there}</span></label>
            </fieldset>
            <button className={`button ${chosen ? 'button-secondary' : 'button-primary'}`} type="submit">{chosen ? 'Show again' : 'Continue'}</button>
          </form>
          <Step intent="stop" mergeId={merge.id} label="Do not join them" pending="Stopping…" tone="secondary" />
        </SurfaceCard>
        {chosen && <SurfaceCard title="Step 4: check and confirm">
          <p><strong>{closing}</strong> closes. <strong>{staying}</strong> stays.</p>
          <Moves data={chosen} />
          <h3>What stays behind</h3>
          <p>{staysBehind} Access lent to the old account and invitations it sent are not carried over.</p>
          {chosen.apps.length > 0 && <p className="context-alert">Download your files first. Sign in to each app with {closing} and save what you want to keep. When that account is deleted, an app may delete what is left there.</p>}
          {chosen.runningServices.length > 0 ? <p className="context-alert" role="alert">Still running in the name of {closing}: {chosen.runningServices.map(item => item.name).join(', ')}. A service or AI agent in your own name cannot change owner. <Link className="text-link inline-text-link" href="/apps/manage/agents">Stop it first</Link>, or keep that account.</p>
            : !state.recentSignIn ? <><p>To confirm, sign in again first.</p><SignInAgain /></>
              : <ActionForm action={action} method="post" className="context-form" pendingLabel="Saving…">
                <input type="hidden" name="intent" value="confirm" /><input type="hidden" name="mergeId" value={merge.id} /><input type="hidden" name="close" value={close} />
                {chosen.apps.length > 0 ? <fieldset className="choice-group"><legend>Tick each app: I have downloaded what I want to keep, and accept that the rest may be lost</legend>
                  {chosen.apps.map(app => <label key={app.clientId}><input type="checkbox" name="app" value={app.clientId} required /><span>{appName(app)} <small>Download your {appName(app)} files first. Last used <LocalTime value={app.lastUsedAt} dateOnly />.</small></span></label>)}
                </fieldset> : <p>{closing} has not been used in any app.</p>}
                <p>Nothing happens for {policy.objectDays} days, and either account can stop it. After that you have {policy.undoDays} days to undo it.</p>
                <button className="button button-primary" type="submit">Join these accounts</button>
              </ActionForm>}
        </SurfaceCard>}
      </section></>;
    }
    if (!state.available) return <><AvailabilityPanel title="Joining accounts is not open yet" description="We must be able to write to both accounts first. Until then, both accounts keep working." />{merge && <Ended merge={merge} />}</>;
    // The other account signed in, in the browser that holds the code.
    if (code && code.personId !== identity.person.id) return <section className="context-grid"><SurfaceCard title="Step 2: confirm this account">
      <p>You are now signed in as <strong>{here}</strong>. Is this your other account?</p>
      {state.recentSignIn ? <Step intent="join" label="Yes, this is my other account" pending="Checking…" tone="primary" /> : <SignInAgain />}
      <p>Nothing changes yet. You choose which account stays in the next step.</p>
    </SurfaceCard></section>;
    if (merge?.status === 'proving' && code) return <section className="context-grid"><SurfaceCard title="Step 2: sign in to your other account">
      <p><strong>{here}</strong> is confirmed. Now sign in to the other account, with its second step if it has one. Finish before <LocalTime value={merge.proofEndsAt} />.</p>
      <p>This signs {here} out of AccessLobby and connected apps in this browser. Save your work in those apps first.</p>
      <ActionForm action="/auth/switch" method="post" className="context-form" pendingLabel="Opening sign-in…">
        <input type="hidden" name="returnTo" value={accountMergePage} />
        <button className="button button-primary" type="submit" name="account" value="other">Sign in to the other account</button>
      </ActionForm>
      <Step intent="stop" mergeId={merge.id} label="Cancel" pending="Stopping…" tone="secondary" />
    </SurfaceCard></section>;
    return <section className="context-grid">
      <SurfaceCard title="Step 1: confirm this account">
        {merge?.status === 'proving' && <p className="context-alert" role="status">You started this in another browser. Go on there, or start again here.</p>}
        <p>You are signed in as <strong>{here}</strong>. You need to be able to sign in to both accounts.</p>
        {state.recentSignIn ? <Step intent="start" label="Start" pending="Starting…" tone="primary" /> : <><p>Sign in again first. This stops someone who finds your screen unlocked.</p><SignInAgain /></>}
        <p>Lost the other account? <Link className="text-link inline-text-link" href="/recovery">Recover it first</Link>.</p>
      </SurfaceCard>
      <SurfaceCard title="How it works">
        <ol className="recovery-steps"><li>You sign in to both accounts, one after the other.</li><li>You choose which account stays, and see what moves.</li>
          <li>We warn both accounts, and the owners of organizations the closing account belongs to. For {policy.objectDays} days, any of them can stop it.</li>
          <li>Then the other account closes. You can undo it for {policy.undoDays} days.</li></ol>
        <p>{staysBehind}</p>
      </SurfaceCard>
      {merge && <Ended merge={merge} />}
    </section>;
  };
  return <AppShell active="identity" title="Join two accounts" description="Bring two AccessLobby accounts of your own together into one." personStatus={identity.person.status}>
    {notice && <p className={`context-alert${notice.role === 'status' ? ' context-success' : ''}`} role={notice.role}>{notice.text}</p>}
    {body()}
    <div className="context-actions"><Link className="text-link" href="/identity">Back to your identity</Link></div>
  </AppShell>;
}
