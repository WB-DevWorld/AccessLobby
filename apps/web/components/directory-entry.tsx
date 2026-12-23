import { loginHref } from '@/lib/auth-return';
import type { DirectoryApplication } from '@/lib/application-directory';

export function DirectoryLogo({ app }: { app: DirectoryApplication }) {
  /* eslint-disable-next-line @next/next/no-img-element -- /app-logo serves a small, already sized PNG */
  const logo = <img className="directory-logo" src={`/app-logo/${app.clientId}`} alt="" width={48} height={48} loading="lazy" />;
  return app.logo ? logo
    : <span className="app-monogram directory-logo" aria-hidden="true">{[...app.name][0]!.toUpperCase()}</span>;
}

/** Who may enter, and where the app starts. */
export function DirectoryEntryDetails({ app }: { app: DirectoryApplication }) {
  return <>
    <p className="directory-entry-note">{app.signupOpen ? 'Open to people with an AccessLobby account.' : 'Not taking new members right now. Only people who joined earlier can enter.'}</p>
    {app.launchUrl ? <a className="text-link" href={app.launchUrl} rel="noreferrer">Open {app.name} <span className="directory-host">({new URL(app.launchUrl).hostname})</span></a>
      : <p className="directory-entry-note">Start from the app’s own website.</p>}
  </>;
}

/** Shown while operators keep the directory for signed-in people. It never says whether an app is listed. */
export function DirectorySignIn() {
  return <div className="empty-state"><h2>Sign in to see the app directory</h2><p>The directory is open to people with an AccessLobby account.</p>
    <a className="button button-primary" href={loginHref('/directory')}>Sign in</a></div>;
}
