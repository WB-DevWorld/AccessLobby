import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';
import { activationErrors, activationStatus } from '@/lib/activation-model';
import { parseApplicationReadiness, readinessReviewLabel } from '@/lib/application-readiness-model';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Application readiness · Operator console' };

export default async function AdminApplicationReadiness({ params }: { params: Promise<{ id: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/applications/${(await params).id}/readiness`} context={context} />;
  const { id } = await params;
  if (!adminUuid(id)) notFound();
  const readiness = await getAdminData(`/v1/admin/applications/${id}/readiness`, parseApplicationReadiness);
  if (!readiness || readiness.application.id.toLowerCase() !== id.toLowerCase()) return <AdminFrame active="applications" title="Application readiness" description="Recorded prerequisites and activation progress.">
    <AvailabilityPanel title="Readiness could not be loaded" description="The application or your access may have changed. Try again." action={<RetryButton />} />
  </AdminFrame>;
  const { application: app, prerequisites, latestJob: job } = readiness;
  const states = { requested: 'Requested · inactive', active: 'Active in registry', suspended: 'Suspended', cancelled: 'Cancelled' };
  const proof = prerequisites.recordedOriginProof;
  return <AdminFrame active="applications" title={`${app.name} readiness`} description="Recorded prerequisites and activation progress.">
    <p><code>{app.clientId}</code> · {states[app.status]}</p>
    <section className="context-grid" aria-label="Application readiness">
      <SurfaceCard title="Recorded prerequisites"><dl className="admin-detail">
        <DataRow label="Owner">{prerequisites.ownerActive ? 'Active' : 'Suspended'}</DataRow>
        <DataRow label="Request state">{prerequisites.requestEligible ? 'Requested and unreviewed' : 'Not eligible for a new activation request'}</DataRow>
        <DataRow label="Connection settings">{prerequisites.configurationValid ? 'Valid stored settings' : 'Needs correction'}</DataRow>
        <DataRow label="Domain proof">{proof.matchesCallback ? 'Recorded for current callback' : 'Not recorded for current callback'}
          {proof.recordedAt && <><br /><AdminDate value={proof.recordedAt} /></>}</DataRow>
        <DataRow label="Independent review">{readinessReviewLabel(prerequisites.review)}
          {prerequisites.review && <><br /><AdminDate value={prerequisites.review.reviewedAt} /></>}</DataRow>
        <DataRow label="Activation request">{prerequisites.recordedChecksMet ? 'Recorded checks met' : 'Incomplete'}</DataRow>
        {app.activatedAt && <DataRow label="Registry activation recorded"><AdminDate value={app.activatedAt} /></DataRow>}
      </dl>
        <details className="information-details">
          <summary>Where these checks come from</summary>
          <p>AccessLobby reads the stored application, domain proof and review. During activation the worker rechecks the domain and sign-in configuration.</p>
        </details>
      </SurfaceCard>
      <SurfaceCard title="Latest activation job">{!job ? <p>No activation job recorded.</p> : <>
        <dl className="admin-detail"><DataRow label="Job"><Link className="text-link" href={`/admin/activations/${job.id}`}>{activationStatus(job.status)}</Link></DataRow>
          <DataRow label="Attempts">{job.attempt} of {job.maxAttempts}</DataRow>
          <DataRow label="Created"><AdminDate value={job.createdAt} /></DataRow><DataRow label="Updated"><AdminDate value={job.updatedAt} /></DataRow>
          <DataRow label="Current configuration">{job.configurationMatches ? 'Matches job' : 'Changed since job'}</DataRow>
          <DataRow label="Current review">{job.reviewMatches ? 'Matches job' : 'Changed or unavailable'}</DataRow>
          <DataRow label="Current authority">{job.authorityCurrent ? 'Recorded authorities still current' : 'Changed or unavailable'}</DataRow>
        </dl>{job.lastError && <p className="context-alert">{activationErrors[job.lastError] ?? 'The private activation job did not complete.'}</p>}
      </>}</SurfaceCard>
    </section>
    {app.status === 'active' && <SurfaceCard title="Check sign-in at the app">
      <p>Registration is active. This view has no result for a person returning to the app and opening a signed-in session.</p>
      <p>Use an admitted test account on the installed app. Confirm the return page, the signed-in person and their local permissions before recording acceptance.</p>
    </SurfaceCard>}
    <p><Link className="text-link" href={`/admin/applications/${app.id}`}>Inspect request</Link> · <Link className="text-link" href="/admin/applications">Applications</Link></p>
  </AdminFrame>;
}
