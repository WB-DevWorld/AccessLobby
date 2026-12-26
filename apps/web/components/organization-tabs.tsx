import Link from 'next/link';
import { workspacePath } from '@/lib/organization-workspace';

const tabs = [['people', 'People', ''], ['teams', 'Teams', '/structure'], ['apps', 'Apps', '/apps'], ['settings', 'Settings', '?section=settings']] as const;

/** The same four places on every main page of an organization. */
export function OrganizationTabs({ id, active }: { id: string; active: (typeof tabs)[number][0] }) {
  return <nav className="page-tabs" aria-label="Organization">{tabs.map(([key, label, suffix]) =>
    <Link prefetch={false} key={key} href={`${workspacePath(id)}${suffix}`} aria-current={active === key ? 'page' : undefined}>{label}</Link>)}</nav>;
}
