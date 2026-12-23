import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { StructureProblem, UnitNotice, UnitTree } from '@/components/organization-units';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { arrangeUnits, loadStructure, loadUnitPeople, parseUnitPageQuery, structurePath, unitKindLabels, unitPath, unitPlaces,
  type UnitPeople, type UnitPeopleFilters } from '@/lib/organization-units';
import { workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Branch, department or team', robots: { index: false, follow: false } };

function FindForm({ path, name, label, value }: { path: string; name: 'find' | 'addFind'; label: string; value: UnitPeopleFilters }) {
  return <form method="get" action={path} className="context-form" aria-label={label}>
    <label htmlFor={name}>AccessLobby ID starts with</label>
    <input id={name} name={name} minLength={4} maxLength={36} pattern="[0-9a-fA-F\-]{4,36}" defaultValue={value.personIdPrefix ?? ''} autoComplete="off" />
    <div className="context-actions"><button className="button button-secondary" type="submit">{label}</button>
      {value.personIdPrefix && <Link className="text-link" href={path}>Show everyone</Link>}</div>
  </form>;
}
const more = (path: string, names: [string, string], filters: UnitPeopleFilters, page: UnitPeople) =>
  `${path}?${new URLSearchParams({ ...(filters.personIdPrefix ? { [names[0]]: filters.personIdPrefix } : {}), [names[1]]: page.nextCursor! })}`;

export default async function UnitPage({ params, searchParams }: {
  params: Promise<{ id: string; unitId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const source = await params;
  if (!workspaceUuid(source.id) || !workspaceUuid(source.unitId)) notFound();
  const id = source.id.toLowerCase(), unitId = source.unitId.toLowerCase(), home = structurePath(id), path = unitPath(id, unitId);
  const query = parseUnitPageQuery(await searchParams), people = query?.people ?? {}, candidates = query?.candidates ?? {};
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  const signedOut = <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  const [structure, memberResult] = await Promise.all([loadStructure(id, identityApi), loadUnitPeople(id, unitId, 'members', people, identityApi)]);
  if (structure.state === 'signed-out' || memberResult.state === 'signed-out') return signedOut;
  if (structure.state !== 'ready') return <StructureProblem state={structure.state} back={home} />;
  const units = arrangeUnits(structure.data.units), unit = units.find(item => item.id === unitId);
  if (!unit) return <StructureProblem state="not-found" back={home} />;
  const manager = structure.data.viewerRole !== 'member', kind = unitKindLabels[unit.kind].toLowerCase();
  // Only owners and administrators may see who could be added, so this read waits for the role.
  const candidateResult = manager ? await loadUnitPeople(id, unitId, 'candidates', candidates, identityApi) : null;
  if (candidateResult?.state === 'signed-out') return signedOut;
  const holder = units.find(item => item.id === unit.parentId), inside = units.some(item => item.parentId === unit.id);
  const members = memberResult.state === 'ready' ? memberResult.data : null, others = candidateResult?.state === 'ready' ? candidateResult.data : null;
  return <AppShell active="contexts" title={unit.name} description={`${unitKindLabels[unit.kind]} in ${holder ? holder.path : structure.data.organizationName}.`}
    personStatus={identity.person.status} actions={<Link className="button button-secondary button-compact" href={home}>All branches, departments and teams</Link>}>
    <UnitNotice code={query?.notice} />
    {!query && <AvailabilityPanel title="These filters are not valid" description="The full lists are shown instead." action={<Link className="text-link" href={path}>Reset this page</Link>} />}
    <section className="context-grid">
      <SurfaceCard title="People">
        {(unit.memberCount > 25 || people.personIdPrefix) && <FindForm path={path} name="find" label="Find people here" value={people} />}
        {!members ? <AvailabilityPanel title="People could not be checked" description="Refresh before changing who is here." action={<RetryButton />} /> :
          members.people.length === 0 ? <p>{people.personIdPrefix ? `Nobody in this ${kind} matches that ID.` : `Nobody is in this ${kind} yet.`}</p> :
            <ul className="context-list">{members.people.map(person => <li key={person.personId}>
              <div><code>{person.personId}</code>{person.personId === identity.person.id ? ' · You' : ''} {person.isLead && <StatusBadge tone="neutral">Lead</StatusBadge>}</div>
              {manager && <ActionForm className="context-actions" action={`${home}/action`} method="post">
                <input type="hidden" name="intent" value="people" /><input type="hidden" name="unitId" value={unit.id} />
                <input type="hidden" name="personId" value={person.personId} />
                <button className="button button-secondary" type="submit" name="change" value={person.isLead ? 'clear_lead' : 'set_lead'}
                  aria-label={`${person.isLead ? 'Remove as lead' : 'Make lead'}: ${person.personId}`}>{person.isLead ? 'Remove as lead' : 'Make lead'}</button>
                <button className="button button-secondary" type="submit" name="change" value="remove" aria-label={`Remove from ${unit.name}: ${person.personId}`}
                  data-confirm={`Remove this person from ${unit.name}? They stay a member of ${structure.data.organizationName}.`}>Remove</button>
              </ActionForm>}
            </li>)}</ul>}
        {members?.nextCursor && <Link className="text-link" href={more(path, ['find', 'after'], people, members)}>Next people</Link>}
      </SurfaceCard>
      {manager && <SurfaceCard title="Add people">
        <p>Choose members of {structure.data.organizationName} who are not in this {kind} yet.</p>
        <FindForm path={path} name="addFind" label="Find members to add" value={candidates} />
        {!others ? <AvailabilityPanel title="Members could not be checked" description="Refresh to see who can be added." action={<RetryButton />} /> :
          others.people.length === 0 ? <p>{candidates.personIdPrefix ? 'No other member matches that ID.' : `Every member is already in this ${kind}.`}</p> :
            <ActionForm className="context-form" action={`${home}/action`} method="post" pendingLabel="Adding people…">
              <input type="hidden" name="intent" value="people" /><input type="hidden" name="unitId" value={unit.id} /><input type="hidden" name="change" value="add" />
              <fieldset className="choice-group unit-choices"><legend>Members</legend>{others.people.map(person => <label key={person.personId}>
                <input type="checkbox" name="personId" value={person.personId} /><span><code>{person.personId}</code>{person.personId === identity.person.id ? ' · You' : ''}</span></label>)}</fieldset>
              <button className="button button-primary" type="submit">Add chosen people</button>
            </ActionForm>}
        {others?.nextCursor && <Link className="text-link" href={more(path, ['addFind', 'addAfter'], candidates, others)}>Next members</Link>}
      </SurfaceCard>}
      {(inside || manager) && <SurfaceCard title={`Inside this ${kind}`}>
        {inside ? <UnitTree organizationId={id} units={units} parentId={unit.id} /> : <p>Nothing sits inside it.</p>}
        {manager && <p><Link className="text-link" href={`${home}?inside=${unit.id}#add`}>Add inside {unit.name}</Link></p>}
      </SurfaceCard>}
      {manager && <SurfaceCard title="Name and place">
        <ActionForm className="context-form" action={`${home}/action`} method="post">
          <input type="hidden" name="intent" value="update" /><input type="hidden" name="unitId" value={unit.id} />
          <input type="hidden" name="expectedRevision" value={unit.revision} />
          <label htmlFor="unit-name">Name</label>
          <input id="unit-name" name="name" required minLength={2} maxLength={80} defaultValue={unit.name} autoComplete="off" />
          <label htmlFor="unit-parent">Inside</label>
          <select id="unit-parent" name="parentId" defaultValue={unit.parentId ?? ''}>
            <option value="">{structure.data.organizationName} (top level)</option>
            {unitPlaces(units, unit.kind, unit.id).map(item => <option key={item.id} value={item.id}>{item.path}</option>)}
          </select>
          <button className="button button-secondary" type="submit">Save changes</button>
        </ActionForm>
        <h3>Close this {kind}</h3>
        {inside ? <p>Move or close everything inside it first.</p> : <ActionForm className="context-form" action={`${home}/action`} method="post" pendingLabel="Closing…">
          <input type="hidden" name="intent" value="close" /><input type="hidden" name="unitId" value={unit.id} />
          <input type="hidden" name="expectedRevision" value={unit.revision} />
          <p>It leaves the structure for good. Its people stay members of the organization.</p>
          <button className="button button-secondary" type="submit" data-confirm={`Close ${unit.name}? This cannot be undone. Its people stay members of the organization.`}>Close {unit.name}</button>
        </ActionForm>}
      </SurfaceCard>}
    </section>
  </AppShell>;
}
