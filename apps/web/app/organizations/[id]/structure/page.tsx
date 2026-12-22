import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { StructureProblem, UnitNotice, UnitTree } from '@/components/organization-units';
import { AccountAccessState, SurfaceCard } from '@/components/ui';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { arrangeUnits, loadStructure, structurePath, unitKindLabels, unitKinds } from '@/lib/organization-units';
import { workspacePath, workspaceUuid } from '@/lib/organization-workspace';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Branches, departments and teams', robots: { index: false, follow: false } };

export default async function StructurePage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: source } = await params;
  if (!workspaceUuid(source)) notFound();
  const id = source.toLowerCase(), path = structurePath(id), query = await searchParams;
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={path} />;
  const structure = await loadStructure(id, identityApi);
  if (structure.state === 'signed-out') return <AccountAccessState result={{ state: 'signed-out' }} returnTo={path} />;
  if (structure.state !== 'ready') return <StructureProblem state={structure.state} back={workspacePath(id)!} />;
  const { organizationName, viewerRole } = structure.data, units = arrangeUnits(structure.data.units), manager = viewerRole !== 'member';
  const inside = units.find(unit => unit.id === query.inside)?.id ?? '';
  return <AppShell active="contexts" title="Branches, departments and teams" description={`How ${organizationName} is arranged.`}
    personStatus={identity.person.status} actions={<Link className="button button-secondary button-compact" href={workspacePath(id)!}>Back to {organizationName}</Link>}>
    <UnitNotice code={typeof query.notice === 'string' ? query.notice : undefined} />
    <section className="context-grid">
      <SurfaceCard title="Structure">
        {units.length ? <UnitTree organizationId={id} units={units} /> :
          <p>{manager ? 'Nothing here yet. Add your first branch, department or team, then choose who is in it.'
            : 'Nothing here yet. The organization’s owners and administrators can add branches, departments and teams.'}</p>}
      </SurfaceCard>
      {manager && <SurfaceCard title="Add a branch, department or team">
        <ActionForm id="add" className="context-form" action={`${path}/action`} method="post" pendingLabel="Adding…">
          <input type="hidden" name="intent" value="create" />
          <label htmlFor="unit-name">Name</label>
          <input id="unit-name" name="name" required minLength={2} maxLength={80} autoComplete="off" />
          <label htmlFor="unit-kind">Kind</label>
          <select id="unit-kind" name="kind" defaultValue="team">{unitKinds.map(kind => <option key={kind} value={kind}>{unitKindLabels[kind]}</option>)}</select>
          <label htmlFor="unit-parent">Inside</label>
          <select id="unit-parent" name="parentId" defaultValue={inside} aria-describedby="unit-parent-help">
            <option value="">{organizationName} (top level)</option>
            {units.map(unit => <option key={unit.id} value={unit.id}>{unit.path}</option>)}
          </select>
          <small id="unit-parent-help">A branch can sit inside a branch, a department inside a branch or department, and a team inside any of them.</small>
          <button className="button button-primary" type="submit">Add</button>
        </ActionForm>
      </SurfaceCard>}
    </section>
    <details className="information-details"><summary>What this changes</summary>
      <p>Being in a branch, department or team, or leading one, does not change anyone’s organization role or give access to an app.</p>
      <p>Everyone in the organization can see this page. Owners and administrators can change it.</p>
    </details>
  </AppShell>;
}
