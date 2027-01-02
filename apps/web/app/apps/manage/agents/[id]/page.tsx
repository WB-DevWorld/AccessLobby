import { MemberName } from '@/components/member-name';
import { PersonInline } from '@/components/person-name';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { machineAccess, machineHistory, machineId, machineKind, machineNotices, machineStatus, parseMachineIdentityDetail, type MachineIdentityDetail } from '@/lib/machine-identities';
import { otherAppLabel } from '@/lib/agent-permissions';
import { issuer, origin } from '@/lib/oidc';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Service or AI agent', robots: { index: false, follow: false } };
const list = '/apps/manage/agents';

export default async function AgentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }> }) {
  const [{ id }, query, identity] = await Promise.all([params, searchParams, getCurrentIdentity()]);
  if (!machineId(id)) notFound();
  const returnTo = `${list}/${id}`;
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: MachineIdentityDetail | null = null, response: Response | undefined;
  try {
    response = await identityApi(`/v1/machine-identities/${id}`);
    if (response.ok) data = parseMachineIdentityDetail(await response.json(), id);
  } catch { /* An outage must not read as a missing record. */ }
  if (response?.status === 404) notFound();
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  const back = <Link className="button button-secondary button-compact" href={list}>All services and agents</Link>;
  if (!data) return <AppShell active="apps" title="Service or AI agent" description="Its details and its stop switch." actions={back}>
    <AvailabilityPanel title="This could not be checked" description="Nothing has changed. Try again." action={<RetryButton />} />
  </AppShell>;
  const { identity: agent, history } = data, status = machineStatus(agent), me = identity.person.id;
  const person = (value: string) => value === me ? 'You' : agent.owner.type === 'organization'
    ? <MemberName organizationId={agent.owner.id} id={value} /> : <PersonInline id={value} name={null} missing="Another person" />;
  const open = !['stopped', 'rejected', 'expired'].includes(agent.state);
  const notice = typeof query.notice === 'string' && Object.hasOwn(machineNotices, query.notice) ? machineNotices[query.notice]! : null;
  const target = <input type="hidden" name="id" value={agent.id} />, version = <input type="hidden" name="expectedVersion" value={agent.version} />;
  return <AppShell active="apps" title={agent.name} description={`${machineKind(agent.kind)} · ${agent.owner.name ?? 'Yours'}`} actions={back}>
    {notice && <p className="context-alert" role={notice.good ? 'status' : 'alert'}>{notice.text}</p>}
    <section className="context-grid" aria-label="Status and details">
      <SurfaceCard title="Status">
        <p><StatusBadge tone={status.tone}>{status.label}</StatusBadge></p><p>{status.text}</p>
        {open && agent.owner.type === 'organization' && agent.responsiblePersonId !== me &&
          <ActionForm className="context-form" action={`${list}/action`} method="post"><input type="hidden" name="intent" value="responsible" />{target}{version}
            <button className="button button-secondary" type="submit" data-confirm={`Become the responsible person for ${agent.name}? You answer for what it does.`}>Take responsibility</button></ActionForm>}
        {open &&
          <ActionForm className="context-form" action={`${list}/action`} method="post" pendingLabel="Stopping…"><input type="hidden" name="intent" value="stop" />{target}
            <button className="button button-danger" type="submit" data-confirm={`Stop ${agent.name} for good? It can no longer sign in or use any app. This cannot be undone.`}>Stop it for good</button></ActionForm>}
      </SurfaceCard>
      <SurfaceCard title="Details"><p>{agent.purpose}</p><dl>
        <DataRow label="Belongs to">{agent.owner.name ?? 'You'}</DataRow>
        <DataRow label="Responsible person">{person(agent.responsiblePersonId)}</DataRow>
        <DataRow label="Registered"><LocalTime value={agent.createdAt} dateOnly /></DataRow>
        <DataRow label={agent.state === 'expired' ? 'Ended' : 'Ends'}><LocalTime value={agent.expiresAt} /></DataRow>
        {agent.applications.map(app => <DataRow label={app.name} key={app.id}>{machineAccess(app.access)}{app.available ? '' : ' · not available now'}</DataRow>)}
        {agent.kind === 'ai_agent' && open && <DataRow label="Link for people" mono>{`${origin()}/apps/agents/${agent.id}`}</DataRow>}
      </dl>
        {agent.kind === 'ai_agent' && open && <p>To act for someone, give them this link. They choose the app, what it may do and an end date, and give the agent a permission number.</p>}</SurfaceCard>
      {agent.requestsApps && <SurfaceCard title="New shops and sites">
        <p>It may ask for sign-in for new apps of {agent.owner.name}. Each one proves its own web address, and AccessLobby reviews it before anyone can sign in there.</p>
        <p><Link className="text-link" href="/apps/manage">See your apps</Link> · <Link className="text-link" href="/developers/services#new-apps">How to ask</Link></p>
      </SurfaceCard>}
      {agent.owner.type === 'organization' && (open || agent.otherApplications.length > 0) && <SurfaceCard title="Apps of other owners">
        {agent.otherApplications.length > 0 && <ul className="agent-history">{agent.otherApplications.map(app => <li key={app.id}>
          <strong>{app.name}</strong> · {machineAccess(app.access)} · {otherAppLabel[app.state]}{app.state === 'allowed' && app.expiresAt && <> until <LocalTime value={app.expiresAt} dateOnly /></>}
          <br /><small>Client ID: <code>{app.clientId}</code></small>
          {['requested', 'allowed', 'paused'].includes(app.state) && <ActionForm action={`${list}/action`} method="post" pendingLabel="Ending…"><input type="hidden" name="intent" value="end-app" />{target}<input type="hidden" name="permissionId" value={app.id} />
            <button className="button button-secondary button-compact" type="submit" data-confirm={`${app.state === 'requested' ? 'Take back the request for' : 'Stop using'} ${app.name}?`}>{app.state === 'requested' ? 'Take back' : 'Stop using'} {app.name}</button></ActionForm>}</li>)}</ul>}
        {agent.state === 'requested' ? <p>After AccessLobby approves it, you can ask other owners here to let it use their apps.</p> : open &&
          <ActionForm className="context-form" action={`${list}/action`} method="post" pendingLabel="Asking…"><input type="hidden" name="intent" value="ask-app" />{target}
            <label htmlFor="other-app">The app’s client ID</label>
            <input id="other-app" name="clientId" required maxLength={80} pattern="[a-z0-9_\-]{1,80}" autoCapitalize="none" autoComplete="off" spellCheck={false} aria-describedby="other-app-help" />
            <small id="other-app-help">Ask the app’s owner for it. They see {agent.owner.name}, and this name and purpose.</small>
            <label htmlFor="other-app-access">What it needs to do</label>
            <select id="other-app-access" name="access" defaultValue="read"><option value="read">Read only</option><option value="write">Read and change</option></select>
            <button className="button button-secondary" type="submit">Ask the owner</button></ActionForm>}
      </SurfaceCard>}
    </section>
    {open && <section className="context-grid" aria-label="Sign-in">
      <SurfaceCard title={agent.signIn ? 'Sign-in key' : 'Add its public key'}>
        {agent.signIn && <dl><DataRow label="Client ID" mono>{agent.signIn.clientId}</DataRow><DataRow label="Key ID" mono>{agent.signIn.keyId}</DataRow></dl>}
        <p>It signs in with its own key pair. The private key stays with it: never send it to anyone, including AccessLobby.</p>
        <details className="information-details"><summary>How to make a key pair</summary>
          <p>Run these where the service or agent runs, then paste the contents of <code>agent-public.pem</code>.</p>
          <pre tabIndex={0}><code>{'openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out agent-private.pem\nopenssl pkey -in agent-private.pem -pubout -out agent-public.pem'}</code></pre></details>
        <ActionForm className="context-form" action={`${list}/action`} method="post" pendingLabel="Saving key…"><input type="hidden" name="intent" value="key" />{target}{version}
          <label htmlFor="agent-key">{agent.signIn ? 'New public key' : 'Public key'}</label>
          <textarea id="agent-key" name="publicKey" required maxLength={4000} rows={6} spellCheck={false} autoCapitalize="none" autoComplete="off" placeholder="-----BEGIN PUBLIC KEY-----" />
          <button className="button button-primary" type="submit" data-confirm={agent.signIn ? 'Replace the key? The current key stops working at once.' : undefined}>{agent.signIn ? 'Replace key' : 'Save public key'}</button>
        </ActionForm>
      </SurfaceCard>
      <SurfaceCard title="For developers">
        <details className="information-details"><summary>How it signs in</summary>
          <p>It asks this address for a token, with <code>grant_type=client_credentials</code> and an assertion of at most one minute signed with its private key (<code>private_key_jwt</code>). A token lasts five minutes.</p>
          <p className="data-mono">{issuer()}/protocol/openid-connect/token</p>
          <p>For each app it swaps the token for a pass: <code>POST /v1/machine-passes</code> at the AccessLobby API, with <code>{'{"clientId":"the-app"}'}</code>, and <code>permissionId</code> when it acts for a person. A pass works in that one app for five minutes. It sends the pass to the app as <code>Authorization: Bearer</code>.</p>
          <p>Use the client ID from this page, never one that an app gives you. Never send the token itself to another owner’s app.</p></details>
        <details className="information-details"><summary>How an app checks it</summary>
          <p>The app sends the pass to the AccessLobby API: <code>GET /v1/machine-entry?clientId=</code> followed by the app’s own client ID. The answer says whether it may read or also change things now, and names the person when it acts for one. The pass alone says neither. An app of the same owner may also accept the token.</p></details>
      </SurfaceCard>
    </section>}
    <SurfaceCard title="History"><ul className="agent-history">{history.map((item, index) => <li key={index}>
      <strong>{machineHistory[item.action]}</strong> · <LocalTime value={item.occurredAt} />{item.actorPersonId && <> · {person(item.actorPersonId)}</>}</li>)}</ul></SurfaceCard>
  </AppShell>;
}
