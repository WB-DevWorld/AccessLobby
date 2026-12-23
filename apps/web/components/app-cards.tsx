'use client';

import { useState } from 'react';
import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import type { AvailableApplication } from '@/lib/applications';
import { applicationLaunchLink, needsEntryGrant } from '@/lib/application-launch';
import { groupApplications, orderApplications } from '@/lib/application-order';

export function entryDescription(app: AvailableApplication) {
  // The entry policy decides first: a current grant admits even when sign-up is closed.
  if (app.admission === 'grant_required') {
    if (app.admitted) return 'Entry granted to you';
    if (app.grantEnded === 'expired') return 'Your entry grant has expired. Ask the team that runs this app to renew it.';
    if (app.grantEnded === 'revoked') return 'Your entry grant was removed. Ask the team that runs this app if you still need access.';
    return 'You can’t enter yet. The team that runs this app decides who can.';
  }
  if (app.signupClosed) return 'Not taking new members right now. Only people who have entered before can enter.';
  if (app.membersOnly) return 'You can enter because you joined earlier. New sign-up is closed.';
  return app.admitted === false ? 'Entry unavailable' : 'Open to signed-in people';
}

function AppCard({ app, compact, query }: { app: AvailableApplication; compact: boolean; query: string }) {
  const launchUrl = applicationLaunchLink(app), favouriteLabel = app.favourite ? 'Remove from favourites' : 'Add to favourites';
  return <li>
    <span className="app-monogram" aria-hidden="true">{app.name.slice(0, 1).toUpperCase()}</span>
    <div><strong>{app.name}</strong>{app.description && <p className="app-card-description">{app.description}</p>}<small>{entryDescription(app)}</small>
      {compact ? app.favourite && <small>Favourite</small> : app.lastUsedAt && <small>Last signed in <LocalTime value={app.lastUsedAt} dateOnly /></small>}
      {launchUrl ? <a className="text-link" href={launchUrl} rel="noreferrer">Open {app.name}</a> :
        needsEntryGrant(app) ? <a className="text-link" href={compact ? '/apps#getting-in' : '#getting-in'}>How to get into {app.name}</a> :
        app.admitted === true && <small>Use the app’s usual sign-in page.</small>}
      {!compact && <ActionForm action="/apps/favourite" method="post">
        <input type="hidden" name="applicationId" value={app.id} /><input type="hidden" name="favourite" value={app.favourite ? 'false' : 'true'} />
        <input type="hidden" name="q" value={query} />
        <button className="app-favourite" type="submit" aria-label={`${favouriteLabel}: ${app.name}`}>{`${app.favourite ? '★' : '☆'} ${favouriteLabel}`}</button>
      </ActionForm>}
    </div>
  </li>;
}

export function AppCards({ applications, compact = false, initialQuery = '' }: {
  applications: AvailableApplication[]; compact?: boolean; initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const term = query.trim().toLowerCase();
  const filtered = orderApplications(applications.filter(app => app.name.toLowerCase().includes(term)));
  const list = (apps: AvailableApplication[]) => <ul className={`app-card-list ${compact ? 'app-card-list-compact' : ''}`}>
    {apps.map(app => <AppCard key={app.id} app={app} compact={compact} query={query.trim()} />)}</ul>;
  const { favourites, recent, others } = groupApplications(filtered);
  // A search, the home card and a list with nothing to group stay one list.
  const grouped = !compact && !term && favourites.length + recent.length > 0;
  return <>
    {!compact && (applications.length > 6 || initialQuery) && <form action="/apps" method="get" className="context-form" role="search" aria-label="Find a listed app">
      <label htmlFor="app-search">Find an app</label>
      <input id="app-search" name="q" type="search" maxLength={80} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="context-actions"><button className="button button-secondary" type="submit">Search apps</button>
        {query && <a className="text-link" href="/apps">Clear search</a>}
      </div>
    </form>}
    {filtered.length === 0 ? <p role="status">No apps match your search.</p> : !grouped ? list(compact ? filtered.slice(0, 4) : filtered) : <>
      {favourites.length > 0 && <section aria-labelledby="favourite-apps"><h3 className="app-group-heading" id="favourite-apps">Favourites</h3>{list(favourites)}</section>}
      {recent.length > 0 && <section aria-labelledby="recent-apps"><h3 className="app-group-heading" id="recent-apps">Recently used</h3>{list(recent)}</section>}
      {others.length > 0 && <section aria-labelledby="other-apps"><h3 className="app-group-heading" id="other-apps">Other apps</h3>{list(others)}</section>}
      <p className="hero-note">Only you can see your favourites and when you last signed in. To take an app out of Recently used, disconnect it in <a className="text-link" href="/apps/connected">Connected apps</a>.</p>
    </>}
  </>;
}
