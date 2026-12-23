import Link from 'next/link';
import { AppShell } from '@/components/app-shell';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, StatusBadge } from '@/components/ui';
import { unitKindLabels, unitNotice, unitPath, type PlacedUnit } from '@/lib/organization-units';

const people = (count: number) => count === 0 ? 'nobody yet' : count === 1 ? '1 person' : `${count} people`;

/** Nested lists, so the order and depth reach a screen reader as well as the eye. */
export function UnitTree({ organizationId, units, parentId = null }: { organizationId: string; units: PlacedUnit[]; parentId?: string | null }) {
  const here = units.filter(unit => unit.parentId === parentId);
  if (!here.length) return null;
  return <ul className="unit-tree">{here.map(unit => <li key={unit.id}>
    <div className="unit-row"><Link className="text-link" href={unitPath(organizationId, unit.id)}>{unit.name}</Link>
      <span>{unitKindLabels[unit.kind]} · {people(unit.memberCount)}</span>
      {unit.viewerIsMember && <StatusBadge tone="neutral">{unit.viewerIsLead ? 'You lead this' : 'You are in this'}</StatusBadge>}</div>
    <UnitTree organizationId={organizationId} units={units} parentId={unit.id} />
  </li>)}</ul>;
}

export function UnitNotice({ code }: { code: string | undefined }) {
  const notice = unitNotice(code);
  return notice && <p className={`context-alert${notice.success ? ' context-success' : ''}`} role={notice.success ? 'status' : 'alert'}>{notice.text}</p>;
}

export function StructureProblem({ state, back }: { state: 'not-found' | 'unavailable'; back: string }) {
  return <AppShell active="contexts" title="Branches, departments and teams" description="How this organization is arranged.">
    {state === 'not-found'
      ? <AvailabilityPanel title="You cannot open this page" description="It may have been closed, or you are not a member of this organization now. If you still need access, ask one of the organization’s owners." />
      : <AvailabilityPanel title="This could not be checked" description="Nothing has changed. Please try again." action={<RetryButton />} />}
    <Link className="text-link" href={back}>Go back</Link>
  </AppShell>;
}
