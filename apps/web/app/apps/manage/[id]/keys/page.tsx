import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { Code } from '@/components/developer-docs';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { applicationKeyNotices, applicationKeyProblems, applicationKeySuccesses, parseApplicationKeys, type ApplicationKeys } from '@/lib/application-keys';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { keyPairCommand } from '@/lib/developer-docs';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App keys', robots: { index: false, follow: false } };

/** DEV-003. States: unavailable, app not active, no key, added, being applied, required, being replaced, a key whose adder left. */
export default async function ApplicationKeysPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }> }) {
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!lifecycleUuid(id)) notFound();
  const app = `/apps/manage/${id}`, returnTo = `${app}/keys`, action = `${returnTo}/action`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationKeys | null = null, status: number | undefined;
  try {
    const response = await identityApi(`/v1/applications/${id}/keys`); status = response.status;
    if (response.ok) data = parseApplicationKeys(await response.json(), id);
  } catch { /* Never show unavailable keys as none. */ }
  if (status === 404) notFound();
  if (status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={app}>Back to the app</Link>;
  const notice = typeof query.notice === 'string' && Object.hasOwn(applicationKeyNotices, query.notice) ? query.notice : null, success = applicationKeySuccesses.includes(notice ?? '');
  const message = notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{applicationKeyNotices[notice]}</p>;
  if (!data) return <AppShell active="apps" title="App keys" description="How your app proves who it is." actions={back}>{message}
    <AvailabilityPanel title="The keys could not be checked" description="Your app keeps working as before. Try again." action={<RetryButton />} />
  </AppShell>;
  const { keys, required, revision, state } = data, inPlace = state === 'in_place', left = keys.filter(key => !key.addedByCurrentManager).length;
  const shared = <input type="hidden" name="expectedRevision" value={revision} />;
  return <AppShell active="apps" title="App keys" description={data.application.name} actions={back}>
    {message}
    {left > 0 && <p className="context-alert" role="alert"><strong>Replace {left === 1 ? 'a key' : `${left} keys`}.</strong> The person who added {left === 1 ? 'it' : 'them'} no longer manages this app and may still have the private half. Add a new key, move your app to it, then remove the old one.</p>}
    <section className="context-grid connection-columns" aria-label="Keys">
      <SurfaceCard title="Current keys">
        {keys.length > 0 || revision > 0 ? <>
          <p><StatusBadge tone={data.problem ? 'warning' : inPlace ? 'success' : 'neutral'}>{data.problem ? 'Not in place' : inPlace ? 'In place' : 'Being put in place'}</StatusBadge></p>
          <p>{data.problem ? applicationKeyProblems[data.problem] : inPlace ? required ? 'Your app must use a key to sign people in.' : keys.length ? 'Your app may use its key, but does not have to yet.' : 'Your app signs people in without a key.'
            : 'This usually takes under a minute.'}{!inPlace && <> <Link className="text-link" href={returnTo}>Check again</Link></>}</p>
        </> : <p>This app has no key. It signs people in without one, which is allowed.</p>}
        {keys.length > 0 && <ul className="connection-checks">{keys.map(key => <li key={key.id}>
          <div className="connection-check-heading"><h3>{key.algorithm} key</h3>{!key.addedByCurrentManager && <StatusBadge tone="warning">Replace</StatusBadge>}</div>
          <p className="connection-check-time">Added <LocalTime value={key.addedAt} /></p>
          <p className="connection-check-time">Key ID <code>{key.keyId}</code></p>
          {data.canChange && (required && keys.length === 1 ? <p className="connection-check-time">To remove it, add another key first.</p> :
            <ActionForm action={action} method="post" pendingLabel="Removing key…">
              <input type="hidden" name="intent" value="remove" />{shared}<input type="hidden" name="keyId" value={key.id} />
              <button className="button button-danger button-compact" type="submit"
                data-confirm={`Remove the key that starts ${key.keyId.slice(0, 8)}? ${required ? 'If your app still uses it, nobody can sign in. ' : ''}A removed key cannot be added again.`}>Remove <span className="sr-only">key {key.keyId.slice(0, 8)}</span></button>
            </ActionForm>)}
        </li>)}</ul>}
        {data.canChange && keys.length > 0 && <ActionForm action={action} method="post" pendingLabel="Saving…">
          <input type="hidden" name="intent" value={required ? 'allow-none' : 'require'} />{shared}
          {required ? <button className="button button-secondary" type="submit"
            data-confirm="Stop requiring a key? Anyone with your client ID could then finish a sign-in as your app, though only at your callback address.">Stop requiring a key</button>
          : inPlace && <><p>When your app is sending its key, make it required.</p>
            <button className="button button-primary" type="submit"
              data-confirm="Require a key? If your app is not sending one yet, nobody can sign in to it until you undo this.">Require a key</button></>}
        </ActionForm>}
      </SurfaceCard>
      {data.canChange ? <SurfaceCard title={keys.length ? 'Replace a key' : 'Add a key'}>
        <ol className="key-steps">
          <li>On your server, make a pair:<Code label="Command that makes a key pair">{keyPairCommand}</Code></li>
          <li>Keep <code>accesslobby-private.pem</code> on the server. Never send it to anyone, including us.</li>
          <li>Paste <code>accesslobby-public.pem</code> here.</li>
        </ol>
        {keys.length >= data.maximumKeys ? <p>An app can have {data.maximumKeys} keys at a time. Remove one to add another.</p> :
          <ActionForm className="context-form" action={action} method="post" pendingLabel="Saving key…">
            <input type="hidden" name="intent" value="add" />{shared}
            <label htmlFor="public-key">Public key</label>
            <textarea id="public-key" name="publicKey" required rows={5} maxLength={2000} spellCheck={false} autoComplete="off" placeholder="-----BEGIN PUBLIC KEY-----" />
            <button className="button button-primary" type="submit">Add key</button>
          </ActionForm>}
        <p><Link className="text-link" href="/developers/connect#keys">How your app uses its key</Link></p>
      </SurfaceCard> : <SurfaceCard title="Changing keys"><p>Keys can be changed only while the app is active.</p></SurfaceCard>}
    </section>
    <details className="information-details"><summary>Why use a key</summary>
      <p>A key lets AccessLobby check that a sign-in is finished by your server and not by someone copying your client ID. Apps with a server should use one. Apps that run only in a browser or on a phone cannot keep a key private and should not.</p>
      <p>If a private key may have leaked, add a new key, move your app to it, and remove the old one. It stops working as soon as the removal is in place.</p>
    </details>
  </AppShell>;
}
