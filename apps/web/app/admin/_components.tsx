import Link from 'next/link';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { RetryButton } from '@/components/retry-button';
import { LocalTime } from '@/components/local-time';
import { AvailabilityPanel, BrandMark, SkipLink } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { OperatorStepUp } from './_step-up';
import type { AdminContext } from '@/lib/admin';
import { adminNextHref, type AdminListKind, type AdminRecordMissing } from '@/lib/admin-model';
import { consoleLoginHref } from '@/lib/auth-return';
import { billingEnabled } from '@/lib/billing';
import { outsideAppsEnabled } from '@/lib/sharing-permissions';
import './admin.css';

export const adminMetadata = { title: 'Operator console', robots: { index: false, follow: false } };
const sections = [
  { key: 'overview', href: '/admin', label: 'Overview' },
  { key: 'people', href: '/admin/people', label: 'People' },
  { key: 'operators', href: '/admin/operators', label: 'Operator access' },
  { key: 'approvals', href: '/admin/approvals', label: 'Approvals' },
  { key: 'organizations', href: '/admin/organizations', label: 'Organizations' },
  { key: 'applications', href: '/admin/applications', label: 'Applications' },
  { key: 'changes', href: '/admin/changes', label: 'App changes' },
  { key: 'agents', href: '/admin/agents', label: 'Services and agents' },
  { key: 'outside', href: '/admin/outside-companies', label: 'Outside companies' },
  { key: 'activations', href: '/admin/activations', label: 'Activation progress' },
  { key: 'audit', href: '/admin/audit', label: 'Operator history' },
  { key: 'registration', href: '/admin/registration', label: 'Sign-up' },
  { key: 'directory', href: '/admin/directory', label: 'Directory' },
  { key: 'ai', href: '/admin/ai', label: 'AI' },
  { key: 'billing', href: '/admin/billing', label: 'Plans and invoices' },
  { key: 'speed', href: '/admin/speed', label: 'Speed' },
  { key: 'legal', href: '/admin/legal', label: 'Legal links' },
  { key: 'reports', href: '/admin/invitation-reports', label: 'Reported invitations' },
  { key: 'deletions', href: '/admin/deletion-requests', label: 'Deletion requests' },
  { key: 'recovery', href: '/admin/recovery-requests', label: 'Recovery requests' },
  { key: 'owners', href: '/admin/owner-requests', label: 'New owner requests' },
] as const;

// Pages await identity, current grants and records before returning this frame.
// Keep primary admin content outside route-wide loading boundaries: a deferred
// client reveal must not hide already-authorized server-rendered records.
export function AdminFrame({ active, title, description, children }: {
  active: typeof sections[number]['key']; title: string; description: string; children: ReactNode;
}) {
  // Only rendered after getAdminContext() returned ready in this render, so the
  // navigation hint needs no second /v1/admin/access call.
  return <AppShell active="admin" title={title} description={description} operatorVisible>
    <nav className="admin-sections" aria-label="Operator console sections">
      {sections.filter(section => (section.key !== 'outside' || outsideAppsEnabled()) && (section.key !== 'billing' || billingEnabled())).map(section => <Link key={section.key} href={section.href} className={`button button-secondary button-compact${section.key === active ? ' admin-section-active' : ''}`}
        aria-current={section.key === active ? 'page' : undefined}>{section.label}</Link>)}
    </nav>
    {children}
  </AppShell>;
}

export function AdminAccessState({ context, returnTo }: { context: Exclude<AdminContext, { state: 'ready' }>; returnTo?: string }) {
  const signedOut = context.state === 'signed-out';
  const unavailable = context.state === 'unavailable';
  if (context.state === 'forbidden' && context.reason === 'operator-step-up-required') return <OperatorStepUp returnTo={returnTo} />;
  return <div className="state-page"><SkipLink />
    <header className="state-page-header"><BrandMark /><ThemeToggle /></header>
    <main className="state-panel" id="main-content">
      <p className="eyebrow">AccessLobby operator console</p>
      <h1>{signedOut ? 'Sign in to continue' : unavailable ? 'Operator access could not be checked' : 'Operator access required'}</h1>
      <p>{signedOut ? 'Sign in with an authorized operator account.' : unavailable ?
        'Operator access is unavailable. Please try again.' :
        'This account needs a platform operator grant. A platform owner or administrator can give one under Operator access.'}</p>
      <div className="state-actions">
        {unavailable ? <RetryButton /> : <a className="button button-primary" href={consoleLoginHref(returnTo, !signedOut)}>{signedOut ? 'Sign in' : 'Use a different account'}</a>}
        <Link className="button button-secondary" href="/account">Your account</Link>
      </div>
    </main>
  </div>;
}

export function AdminSearch({ kind, q }: { kind: Exclude<AdminListKind, 'audit'>; q: unknown }) {
  return <form className="context-form admin-search" method="get" action={`/admin/${kind}`} role="search">
    <label htmlFor="admin-query">{kind === 'people' ? 'Name, or start of the AccessLobby ID' : kind === 'organizations' ? 'Organization name or ID' : 'Application name or client ID'}</label>
    <div className="admin-search-controls"><input id="admin-query" name="q" type="search" maxLength={120} autoCapitalize="none" spellCheck={false}
      defaultValue={typeof q === 'string' && q.length <= 120 ? q : ''} />
      <button className="button button-primary" type="submit">Search</button><Link className="button button-secondary" href={`/admin/${kind}`}>Clear</Link></div>
    {kind === 'people' && <small>Enter at least two letters of a name, or four characters of an ID.</small>}
  </form>;
}

export function AdminPagination({ kind, q, nextCursor }: { kind: AdminListKind; q?: unknown; nextCursor: string | null }) {
  const href = nextCursor ? adminNextHref(kind, q, nextCursor) : null;
  return <div className="context-actions" role="group" aria-label="Results pagination">
    {href ? <Link className="button button-secondary" href={href}>Next page</Link> : <p className="hero-note">End of these results.</p>}
    <Link className="text-link" href={`/admin/${kind}${typeof q === 'string' && q.trim() ? `?${new URLSearchParams({ q: q.trim() })}` : ''}`}>First page</Link>
  </div>;
}

export function AdminTable({ label, children }: { label: string; children: ReactNode }) {
  return <div className="admin-table-wrap" role="region" aria-label={label} tabIndex={0}><table className="admin-table">{children}</table></div>;
}
export function AdminDate({ value }: { value: string }) {
  return <LocalTime value={value} />;
}
/** Why one record is not shown. `name` reads after "This", for example "person". */
export function AdminRecordUnavailable({ name, missing }: { name: string; missing: AdminRecordMissing }) {
  if (missing === 'not-found') return <AvailabilityPanel title={`This ${name} was not found`} description="Check the ID or link. The record may have been removed." />;
  if (missing === 'forbidden') return <AvailabilityPanel title={`You cannot open this ${name}`}
    description="Your operator role does not allow it now. A platform owner or administrator can change it under Operator access." />;
  return <AvailabilityPanel title={`This ${name} could not be checked`} description="Nothing has changed. Please try again." action={<RetryButton />} />;
}
export function InvalidAdminQuery() {
  return <p className="context-alert" role="alert">Check your search text or use a valid results link.</p>;
}
