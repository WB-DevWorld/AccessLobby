import Link from 'next/link';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { operatorQueues, parseOperatorWaiting } from '@/lib/operator-waiting';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from './_components';

export const dynamic = 'force-dynamic';
export const metadata = adminMetadata;

export default async function AdminOverview() {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={'/admin'} context={context} />;
  const waiting = await getAdminData('/v1/admin/waiting', parseOperatorWaiting);
  return <AdminFrame active="overview" title="Operator console" description="Manage people and connected apps.">
    {!waiting ? <AvailabilityPanel title="Waiting requests could not be checked" description="Something may be waiting for an operator. Please try again, or open each list above." action={<RetryButton />} />
      : <SurfaceCard title="Waiting for an operator">
        {waiting.length === 0 ? <p>No recovery, new owner, approval, app change, deletion, reported invitation or service request needs an operator now.</p>
          : <ul className="admin-waiting">{waiting.map(item => <li key={item.queue}>
            <Link className="text-link" href={operatorQueues[item.queue].href}>{operatorQueues[item.queue].title}: {item.count}</Link>
            <span>Oldest waiting since <AdminDate value={item.since} />.{item.lapsesAt && <> The first closes by itself on <AdminDate value={item.lapsesAt} />.</>}</span>
          </li>)}</ul>}
      </SurfaceCard>}
    <section className="context-grid" aria-label="Operator tasks">
      <SurfaceCard title="People and organizations">
        <div className="context-actions"><Link className="button button-secondary" href="/admin/people">Find a person</Link><Link className="text-link" href="/admin/organizations">Browse organizations</Link></div>
      </SurfaceCard>
      <SurfaceCard title="Application review">
        <Link className="button button-primary" href="/admin/applications">Review applications</Link></SurfaceCard>
      <SurfaceCard title="Operator history"><Link className="button button-secondary" href="/admin/audit">View operator history</Link></SurfaceCard>
      <SurfaceCard title="Activation progress">
        <Link className="button button-secondary" href="/admin/activations">View activation progress</Link></SurfaceCard>
    </section>
    <section aria-label="Operator permissions"><p>
      {context.access.capabilities.reviewApplications && 'You can review application requests. '}
      {context.access.capabilities.managePeople && 'You can manage person status. '}
      {context.access.capabilities.activateApplications && 'You can request and retry reviewed activations.'}
      {!context.access.capabilities.reviewApplications && !context.access.capabilities.managePeople && !context.access.capabilities.activateApplications && 'Read-only access.'}
    </p></section>
    <SurfaceCard title="Realms and sign-in settings">
      <details className="information-details"><summary>Realm details</summary>
        <p>Use private Keycloak administration for realm and sign-in settings. Its browser access has not been verified.</p>
        <p>This environment uses <code>accesslobby-first-party</code>. Connected apps receive clients within it; organizations do not create realms.</p>
        <p>Realm creation, credentials, authentication policy and email settings require private administration. Additional trust domains need separate setup.</p>
      </details>
    </SurfaceCard>
  </AdminFrame>;
}
