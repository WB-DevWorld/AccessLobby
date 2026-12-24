import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { SurfaceCard } from '@/components/ui';
import { getAdminContext, getAdminRecord } from '@/lib/admin';
import { adminUuid } from '@/lib/admin-model';
import { parseOperatorPictures, pictureDecisionNotices } from '@/lib/application-pictures';
import { AdminAccessState, AdminFrame, AdminRecordUnavailable, adminMetadata } from '../../../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'App pictures · Operator console' };

/** DIR-005: what the owner added, and the power to take it down. */
export default async function ApplicationPictures({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id } = await params, context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo={`/admin/applications/${id}/pictures`} context={context} />;
  if (!adminUuid(id)) notFound();
  const { data: detail, missing } = await getAdminRecord(`/v1/admin/applications/${id}/pictures`, parseOperatorPictures);
  if (!detail || detail.application.id !== id.toLowerCase()) return <AdminFrame active="applications" title="App pictures" description="The pictures on the app’s public page.">
    <AdminRecordUnavailable name="application" missing={missing} />
  </AdminFrame>;
  const { application: app, pictures, blocked } = detail, { notice: key } = await searchParams;
  const notice = typeof key === 'string' && Object.hasOwn(pictureDecisionNotices, key) ? pictureDecisionNotices[key] : null;
  const good = ['blocked', 'allowed', 'unchanged'].includes(String(key));
  return <AdminFrame active="applications" title="App pictures" description="The pictures on the app’s public page. The app’s owner chooses them.">
    <Link className="text-link" href={`/admin/applications/${app.id}`}>Back to application</Link>
    {notice && <p className={`context-alert${good ? ' context-success' : ''}`} role={good ? 'status' : 'alert'}>{notice}</p>}
    <section className="context-grid" aria-label="App picture details">
      <SurfaceCard title={app.name}>
        <p>{blocked ? 'An operator took these pictures down. The public does not see them.' : pictures.length ? 'The public sees these while the app is listed.' : 'The owner has added no pictures.'}</p>
        {pictures.length > 0 && <ul className="picture-list">{pictures.map(picture => <li key={picture.id}>
          {/* eslint-disable-next-line @next/next/no-img-element -- already small, and private to operators */}
          <img src={`/admin/applications/${app.id}/pictures/${picture.id}`} alt="" width={picture.width} height={picture.height} loading="lazy" />
          <p>{picture.description}</p></li>)}</ul>}
      </SurfaceCard>
      <SurfaceCard title={blocked ? 'Allow pictures again' : 'Take the pictures down'}>
        {!detail.canChange ? <p>Only a platform owner, platform administrator or application operator can change this.</p> :
          <ActionForm key={String(blocked)} className="context-form" action={`/admin/applications/${app.id}/pictures/action`} method="post" pendingLabel="Saving decision…">
            <label htmlFor="picture-reference">Change reference</label>
            <input id="picture-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} aria-describedby="picture-reference-help" />
            <small id="picture-reference-help">A short note for the operator history, without spaces. Needs a fresh second sign-in step. {blocked
              ? 'The pictures that are still here show again at once.' : 'The owner sees that AccessLobby took the pictures down and cannot add new ones until you allow it. The rest of the listing stays.'}</small>
            <div className="context-actions">{blocked
              ? <button className="button button-primary" type="submit" name="blocked" value="false">Allow pictures again</button>
              : <button className="button button-danger" type="submit" name="blocked" value="true" data-confirm={`Take down all pictures of ${app.name}?`}>Take down</button>}</div>
          </ActionForm>}
      </SurfaceCard>
    </section>
  </AdminFrame>;
}
