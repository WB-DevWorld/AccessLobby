import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';
import { applicationLogoNotices, parseApplicationLogo } from '@/lib/application-logo';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'App logo · Operator console' };
export default async function ApplicationLogo({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }>;
}) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/applications/${(await params).id}/logo`} context={context} />;
  const { id } = await params; if (!adminUuid(id)) notFound();
  const detail = await getAdminData(`/v1/admin/applications/${id}/logo`, parseApplicationLogo);
  if (!detail || detail.application.id !== id.toLowerCase()) return <AdminFrame active="applications" title="App logo" description="Manage the logo people see when they sign in.">
    <AvailabilityPanel title="Logo details unavailable" description="Try loading this application again." action={<RetryButton />} />
  </AdminFrame>;
  const { application: app, logo } = detail, key = (await searchParams).notice;
  const notice = typeof key === 'string' && Object.hasOwn(applicationLogoNotices, key) ? applicationLogoNotices[key] : null;
  const action = `/admin/applications/${app.id}/logo/action`;
  const referenceField = (field: string) => <>
    <input type="hidden" name="expectedVersion" value={logo.version} />
    <label htmlFor={field}>Change reference</label>
    <input id={field} name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} />
  </>;
  return <AdminFrame active="applications" title="App logo" description="People coming from this app see its logo when they sign in or create an account.">
    <Link className="text-link" href={`/admin/applications/${app.id}`}>Back to application</Link>
    {notice && <p className="context-alert" role={['saved', 'removed'].includes(key ?? '') ? 'status' : 'alert'}>{notice}</p>}
    <section className="context-grid" aria-label="App logo details">
      <SurfaceCard title={app.name}>
        {/* eslint-disable-next-line @next/next/no-img-element -- inline reviewed bytes need no optimizer */}
        {logo.png ? <img className="app-logo-preview" src={`data:image/png;base64,${logo.png}`} alt={`Current logo for ${app.name}`} /> : <p>No logo yet. Sign-in pages show the app’s name.</p>}
        <dl className="admin-detail">
          {logo.updatedAt && <DataRow label="Last updated"><AdminDate value={logo.updatedAt} /></DataRow>}
          {logo.reference && <DataRow label="Change reference" mono>{logo.reference}</DataRow>}
        </dl>
      </SurfaceCard>
      <SurfaceCard title={logo.png ? 'Replace logo' : 'Add logo'}>
        {!context.access.capabilities.activateApplications ? <p>Changing a logo requires an application operator grant.</p> :
          !detail.canManage ? <p>Logos are available for active first-party apps.</p> : <>
            <ActionForm className="context-form" method="post" encType="multipart/form-data" action={action} pendingLabel="Saving logo…">
              <input type="hidden" name="intent" value="save" />
              <label htmlFor="app-logo">Logo image</label>
              <input id="app-logo" name="logo" type="file" accept="image/png" required aria-describedby="app-logo-help" />
              <small id="app-logo-help">PNG, up to 256 KB, 64 to 2048 pixels on each side. It appears on a white tile, so use the version made for light backgrounds.</small>
              {referenceField('logo-reference')}
              <button className="button button-primary" type="submit" data-confirm={`Show this logo to everyone who signs in from ${app.name}? Confirm the app is allowed to use it.`}>Save logo</button>
            </ActionForm>
            {logo.png && <details className="information-details"><summary>Remove logo</summary>
              <ActionForm className="context-form" method="post" encType="multipart/form-data" action={action} pendingLabel="Removing logo…">
                <input type="hidden" name="intent" value="remove" />{referenceField('logo-remove-reference')}
                <button className="button button-danger" type="submit" data-confirm={`Remove the logo for ${app.name}? Sign-in pages will show only its name.`}>Remove logo</button>
              </ActionForm></details>}
          </>}
      </SurfaceCard>
    </section>
  </AdminFrame>;
}
