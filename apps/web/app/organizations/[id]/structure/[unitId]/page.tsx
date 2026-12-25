import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { MemberLabel } from '@/components/member-name';
import { AppShell } from '@/components/app-shell';
import { LocalTime } from '@/components/local-time';
import { StructureProblem, UnitNotice, UnitTree } from '@/components/organization-units';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { capabilities, capabilityLabels } from '@/lib/company-access';
import { loadMemberNames, memberLabel } from '@/lib/member-names';
import { arrangeUnits, loadStructure, loadUnitApps, loadUnitPeople, parseUnitPageQuery, structurePath, unitKindLabels, unitPath, unitPlaces,
  type UnitApps, type UnitLoad, type UnitPeople, type UnitPeopleFilters } from '@/lib/organization-units';
import { workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Branch, department or team', robots: { index: false, follow: false } };

function FindForm({ path, name, label, value }: { path: string; name: 'find' | 'addFind'; label: string; value: UnitPeopleFilters }) {
  return <form method="get" action={path} className="context-form" aria-label={label}>
    <label htmlFor={name}>Name, or start of the AccessLobby ID</label>
    <input id={name} name={name} type="search" maxLength={80} defaultValue={value.name ?? value.personIdPrefix ?? ''} autoComplete="off" />
    <div className="context-actions"><button className="button button-secondary" type="submit">{label}</button>
      {(value.name ?? value.personIdPrefix) && <Link className="text-link" href={path}>Show everyone</Link>}</div>
  </form>;
}
const more = (path: string, names: [string, string], filters: UnitPeopleFilters, page: UnitPeople) =>
  `${path}?${new URLSearchParams({ ...(filters.name ?? filters.personIdPrefix ? { [names[0]]: (filters.name ?? filters.personIdPrefix)! } : {}), [names[1]]: page.nextCursor! })}`;

/** UNIT-002: an app for everyone directly in this unit, now and when they join. */
function Apps({ action, unitId, name, kind, inside, apps }: { action: string; unitId: string; name: string; kind: string; inside: boolean; apps: UnitLoad<UnitApps> }) {
  if (apps.state !== 'ready') return <SurfaceCard title="Apps for everyone here" id="apps">
    <AvailabilityPanel title="Apps could not be checked" description="Refresh before giving or stopping an app." action={<RetryButton />} />
  </SurfaceCard>;
  const { rules, available } = apps.data;
  return <SurfaceCard title="Apps for everyone here" id="apps">
    <p>Give an app to the whole {kind}. People get it when they join and lose it when they leave.{inside ? ` People who are only in something inside ${name} are not included.` : ''}</p>
    {rules.length > 0 && <ul className="context-list">{rules.map(rule => <li key={rule.id}>
      <div><strong>{rule.applicationName}</strong><br />{rule.capabilities.map(item => capabilityLabels[item]).join(', ')} · {rule.days} {rule.days === 1 ? 'day' : 'days'} for each person
        <br />{rule.renews ? 'Renews by itself a week before it ends, while they are still here.' : 'Ends after its days unless someone renews it.'}
        {rule.endingSoon > 0 && rule.firstEnd && <><br /><strong>{rule.endingSoon} {rule.endingSoon === 1 ? 'person’s' : 'people’s'} access ends within two weeks</strong>, the first on <LocalTime value={rule.firstEnd} />.</>}</div>
      {!rule.renews && rule.endingSoon > 0 && <ActionForm action={action} method="post" pendingLabel="Renewing…">
        <input type="hidden" name="intent" value="renew-app" /><input type="hidden" name="unitId" value={unitId} /><input type="hidden" name="ruleId" value={rule.id} />
        <button className="button button-primary" type="submit" aria-label={`Renew for ${rule.days} days: ${rule.applicationName}`}>Renew for {rule.days} days</button>
      </ActionForm>}
      <ActionForm action={action} method="post" pendingLabel="Stopping…">
        <input type="hidden" name="intent" value="stop-app" /><input type="hidden" name="unitId" value={unitId} /><input type="hidden" name="ruleId" value={rule.id} />
        <button className="button button-secondary" type="submit" aria-label={`Stop giving ${rule.applicationName}`}
          data-confirm={`Stop giving ${rule.applicationName} to ${name}? What it gave them ends now. Access they were given another way stays.`}>Stop</button>
      </ActionForm>
    </li>)}</ul>}
    {available.length === 0 ? <p>{rules.length ? `Every app this organization uses is already given to this ${kind}.` : 'This organization has no apps to give yet.'}</p> :
      <ActionForm className="context-form" action={action} method="post" pendingLabel="Giving app…">
        <input type="hidden" name="intent" value="give-app" /><input type="hidden" name="unitId" value={unitId} />
        <label htmlFor="unit-app">App</label>
        <select id="unit-app" name="installationId" required defaultValue={available.length === 1 ? available[0]!.installationId : ''}>
          {available.length > 1 && <option value="" disabled>Choose an app</option>}
          {available.map(item => <option key={item.installationId} value={item.installationId}>{item.applicationName}</option>)}
        </select>
        <fieldset className="choice-group unit-choices"><legend>What they can do</legend>
          {capabilities.map(item => <label key={item}><input type="checkbox" name="capability" value={item} /> <span>{capabilityLabels[item]}</span></label>)}</fieldset>
        <label htmlFor="unit-app-days">For how many days</label>
        <input id="unit-app-days" name="days" type="number" inputMode="numeric" required min={1} max={400} defaultValue={90} aria-describedby="unit-app-days-help" />
        <small id="unit-app-days-help">Counted for each person from today, or from the day they join.</small>
        <fieldset className="choice-group unit-choices"><legend>When the days run out</legend>
          <label><input type="checkbox" name="renews" value="yes" /> <span>Renew by itself while they are still here</span></label></fieldset>
        <button className="button button-primary" type="submit">Give to everyone here</button>
      </ActionForm>}
  </SurfaceCard>;
}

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
  // Only owners and administrators may see who could be added and which apps are given, so these reads wait for the role.
  const [candidateResult, apps] = manager ? await Promise.all([loadUnitPeople(id, unitId, 'candidates', candidates, identityApi),
    loadUnitApps(id, unitId, identityApi)]) : [null, null];
  if (candidateResult?.state === 'signed-out' || apps?.state === 'signed-out') return signedOut;
  const holder = units.find(item => item.id === unit.parentId), inside = units.some(item => item.parentId === unit.id);
  const members = memberResult.state === 'ready' ? memberResult.data : null, others = candidateResult?.state === 'ready' ? candidateResult.data : null;
  const names = new Map((await loadMemberNames(id, [...members?.people ?? [], ...others?.people ?? []].map(item => item.personId), identityApi)).map(item => [item.personId, item.name]));
  return <AppShell active="contexts" title={unit.name} description={`${unitKindLabels[unit.kind]} in ${holder ? holder.path : structure.data.organizationName}.`}
    personStatus={identity.person.status} actions={<Link className="button button-secondary button-compact" href={home}>All branches, departments and teams</Link>}>
    <UnitNotice code={query?.notice} />
    {!query && <AvailabilityPanel title="These filters are not valid" description="The full lists are shown instead." action={<Link className="text-link" href={path}>Reset this page</Link>} />}
    <section className="context-grid">
      <SurfaceCard title="People">
        {(unit.memberCount > 25 || (people.name ?? people.personIdPrefix)) && <FindForm path={path} name="find" label="Find people here" value={people} />}
        {!members ? <AvailabilityPanel title="People could not be checked" description="Refresh before changing who is here." action={<RetryButton />} /> :
          members.people.length === 0 ? <p>{people.name ?? people.personIdPrefix ? `Nobody in this ${kind} matches that. People who have not shared a name are found by their ID.` : `Nobody is in this ${kind} yet.`}</p> :
            <ul className="context-list">{members.people.map(person => <li key={person.personId}>
              <div><MemberLabel id={person.personId} name={names.get(person.personId) ?? null} />{person.personId === identity.person.id ? ' · You' : ''} {person.isLead && <StatusBadge tone="neutral">Lead</StatusBadge>}</div>
              {manager && <ActionForm className="context-actions" action={`${home}/action`} method="post">
                <input type="hidden" name="intent" value="people" /><input type="hidden" name="unitId" value={unit.id} />
                <input type="hidden" name="personId" value={person.personId} />
                <button className="button button-secondary" type="submit" name="change" value={person.isLead ? 'clear_lead' : 'set_lead'}
                  aria-label={`${person.isLead ? 'Remove as lead' : 'Make lead'}: ${memberLabel(person.personId, names.get(person.personId))}`}>{person.isLead ? 'Remove as lead' : 'Make lead'}</button>
                <button className="button button-secondary" type="submit" name="change" value="remove" aria-label={`Remove from ${unit.name}: ${memberLabel(person.personId, names.get(person.personId))}`}
                  data-confirm={`Remove this person from ${unit.name}? They stay a member of ${structure.data.organizationName}.${apps?.state === 'ready' && apps.data.rules.length ? ' Apps they have through it end now.' : ''}`}>Remove</button>
              </ActionForm>}
            </li>)}</ul>}
        {members?.nextCursor && <Link className="text-link" href={more(path, ['find', 'after'], people, members)}>Next people</Link>}
      </SurfaceCard>
      {manager && <SurfaceCard title="Add people">
        <p>Choose members of {structure.data.organizationName} who are not in this {kind} yet.</p>
        <FindForm path={path} name="addFind" label="Find members to add" value={candidates} />
        {!others ? <AvailabilityPanel title="Members could not be checked" description="Refresh to see who can be added." action={<RetryButton />} /> :
          others.people.length === 0 ? <p>{candidates.name ?? candidates.personIdPrefix ? 'No other member matches that. People who have not shared a name are found by their ID.' : `Every member is already in this ${kind}.`}</p> :
            <ActionForm className="context-form" action={`${home}/action`} method="post" pendingLabel="Adding people…">
              <input type="hidden" name="intent" value="people" /><input type="hidden" name="unitId" value={unit.id} /><input type="hidden" name="change" value="add" />
              <fieldset className="choice-group unit-choices"><legend>Members</legend>{others.people.map(person => <label key={person.personId}>
                <input type="checkbox" name="personId" value={person.personId} /><span><MemberLabel id={person.personId} name={names.get(person.personId) ?? null} />{person.personId === identity.person.id ? ' · You' : ''}</span></label>)}</fieldset>
              <button className="button button-primary" type="submit">Add chosen people</button>
            </ActionForm>}
        {others?.nextCursor && <Link className="text-link" href={more(path, ['addFind', 'addAfter'], candidates, others)}>Next members</Link>}
      </SurfaceCard>}
      {apps && <Apps action={`${home}/action`} unitId={unit.id} name={unit.name} kind={kind} inside={inside} apps={apps} />}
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
          <button className="button button-secondary" type="submit" data-confirm={`Close ${unit.name}? This cannot be undone. Its people stay members of the organization, and apps given to all of them here end now.`}>Close {unit.name}</button>
        </ActionForm>}
      </SurfaceCard>}
    </section>
  </AppShell>;
}
