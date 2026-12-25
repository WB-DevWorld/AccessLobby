import { loginHref } from '@/lib/auth-return';
import { applicationCategories } from '@/lib/application-categories';
import type { DirectoryApplication, DirectoryOwner } from '@/lib/application-directory';
import type { DirectoryOrganization } from '@/lib/directory';
import { organizationTypeLabel } from '@/lib/organization-profile';
import { PublicNavigationLink as Link } from './browsing-preferences';

export function DirectoryLogo({ app }: { app: DirectoryApplication }) {
  /* eslint-disable-next-line @next/next/no-img-element -- /app-logo serves a small, already sized PNG */
  const logo = <img className="directory-logo" src={`/app-logo/${app.clientId}`} alt="" width={48} height={48} loading="lazy" />;
  return app.logo ? logo : <DirectoryMonogram name={app.name} />;
}
export function DirectoryMonogram({ name }: { name: string }) {
  return <span className="app-monogram directory-logo" aria-hidden="true">{[...name][0]!.toUpperCase()}</span>;
}

export const directoryOrganizationHref = (id: string) => `/directory/organizations/${id}`;
/** Named only when that organization chose to be listed too. */
export function DirectoryOwnerLink({ organization }: { organization: DirectoryOwner | null }) {
  return organization && <p className="directory-entry-note">From <Link className="text-link" href={directoryOrganizationHref(organization.id)}>{organization.name}</Link></p>;
}
/** The organization's own words for what it is, or nothing. */
export const organizationKind = ({ organizationType, businessCategory }: DirectoryOrganization) =>
  [organizationType && organizationTypeLabel(organizationType), businessCategory].filter(Boolean).join(' · ');

export function DirectoryApplicationItem({ app }: { app: DirectoryApplication & { organization?: DirectoryOwner | null } }) {
  return <li><DirectoryLogo app={app} />
    <div><h3><Link href={`/directory/${app.clientId}`}>{app.name}</Link></h3><p>{app.description}</p>
      {app.category && <p className="directory-entry-note">{applicationCategories[app.category]}</p>}
      <DirectoryOwnerLink organization={app.organization ?? null} /><DirectoryEntryDetails app={app} /></div>
  </li>;
}
export function DirectoryOrganizationItem({ organization }: { organization: DirectoryOrganization }) {
  const kind = organizationKind(organization);
  return <li><DirectoryMonogram name={organization.name} />
    <div><h3><Link href={directoryOrganizationHref(organization.id)}>{organization.name}</Link></h3>
      {kind && <p className="directory-entry-note">{kind}</p>}<p>{organization.description}</p></div>
  </li>;
}

/** Who may enter, and where the app starts. */
export function DirectoryEntryDetails({ app }: { app: DirectoryApplication }) {
  return <>
    <p className="directory-entry-note">{app.signupOpen ? 'Open to people with an AccessLobby account.' : 'Not taking new members right now. Only people who joined earlier can enter.'}</p>
    {app.launchUrl ? <a className="text-link" href={app.launchUrl} rel="noreferrer">Open {app.name} <span className="directory-host">({new URL(app.launchUrl).hostname})</span></a>
      : <p className="directory-entry-note">Start from the app’s own website.</p>}
  </>;
}

/** Shown while operators keep the directory for signed-in people. It never says what is listed. */
export function DirectorySignIn() {
  return <div className="empty-state"><h2>Sign in to see the directory</h2><p>The directory is open to people with an AccessLobby account.</p>
    <a className="button button-primary" href={loginHref('/directory')}>Sign in</a></div>;
}
