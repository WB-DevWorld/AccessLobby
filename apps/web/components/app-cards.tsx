'use client';

import { useState } from 'react';
import type { AvailableApplication } from '@/lib/applications';
import { applicationLaunchLink, needsEntryGrant } from '@/lib/application-launch';

function entryDescription(app: AvailableApplication) {
  // A grant admits even when sign-up is closed, so the entry policy comes first.
  if (app.admission === 'grant_required') {
    return app.admitted ? 'Entry granted to you' : 'You can’t enter yet. The team that runs this app decides who can.';
  }
  if (app.signupClosed) return 'Not taking new members right now. Existing members can still sign in.';
  return app.admitted === false ? 'Entry unavailable' : 'Open to signed-in people';
}

export function AppCards({ applications, compact = false, initialQuery = '' }: {
  applications: AvailableApplication[]; compact?: boolean; initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const term = query.trim().toLowerCase();
  const filtered = applications.filter(app => app.name.toLowerCase().includes(term));
  const shown = compact ? filtered.slice(0, 4) : filtered;
  return <>
    {!compact && (applications.length > 6 || initialQuery) && <form action="/apps" method="get" className="context-form" role="search" aria-label="Find a listed app">
      <label htmlFor="app-search">Find an app</label>
      <input id="app-search" name="q" type="search" maxLength={80} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="context-actions"><button className="button button-secondary" type="submit">Search apps</button>
        {query && <a className="text-link" href="/apps">Clear search</a>}
      </div>
    </form>}
    {shown.length === 0 ? <p role="status">No apps match your search.</p> : <ul className={`app-card-list ${compact ? 'app-card-list-compact' : ''}`}>{shown.map(app => {
      const launchUrl = applicationLaunchLink(app);
      return <li key={app.id}>
        <span className="app-monogram" aria-hidden="true">{app.name.slice(0, 1).toUpperCase()}</span>
        <div><strong>{app.name}</strong><small>{entryDescription(app)}</small>
          {launchUrl ? <a className="text-link" href={launchUrl} rel="noreferrer">Open {app.name}</a> :
            needsEntryGrant(app) ? <a className="text-link" href={compact ? '/apps#getting-in' : '#getting-in'}>How to get into {app.name}</a> :
            app.admitted === true && <small>Use the app’s usual sign-in page.</small>}
        </div>
      </li>;
    })}</ul>}
  </>;
}
