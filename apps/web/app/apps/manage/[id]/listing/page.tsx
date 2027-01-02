import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { AppShell } from '@/components/app-shell';
import { PictureField } from '@/components/picture-field';
import { LocalTime } from '@/components/local-time';
import { RetryButton } from '@/components/retry-button';
import { AccountAccessState, AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { applicationCategories } from '@/lib/application-categories';
import { applicationListingNotices, listingNoticeSucceeded, listingState, parseApplicationListing, type ApplicationListing } from '@/lib/application-directory';
import { lifecycleUuid } from '@/lib/application-lifecycle';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'App description and listing', robots: { index: false, follow: false } };

export default async function ApplicationListingPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id } = await params, returnTo = `/apps/manage/${id}/listing`;
  if (!lifecycleUuid(id)) notFound();
  const identity = await getCurrentIdentity();
  if (identity.state !== 'ready') return <AccountAccessState result={identity} returnTo={returnTo} />;
  let data: ApplicationListing | null = null, response: Response | undefined;
  try { response = await identityApi(`/v1/applications/${id}/listing`); } catch { /* Retry below. */ }
  if (response?.status === 404) notFound();
  if (response?.status === 401) return <AccountAccessState result={{ state: 'signed-out' }} returnTo={returnTo} />;
  if (response?.status === 403) return <AccountAccessState result={{ state: 'restricted' }} returnTo={returnTo} />;
  if (response?.ok) { try { data = parseApplicationListing(await response.json()); } catch { /* Do not show unconfirmed details. */ } }
  const back = <Link className="button button-secondary button-compact" href={`/apps/manage/${id}`}>Back to the app</Link>;
  if (!data || data.application.id !== id.toLowerCase()) return <AppShell active="apps" title="Description and listing" description="What people read about your app." actions={back}>
    <AvailabilityPanel title="The listing could not be loaded" description="Your app’s listing has not changed. Try again." action={<RetryButton />} />
  </AppShell>;
  const { application: app, listing, longDescription: long, pictures } = data, state = listingState(data);
  const { notice: key } = await searchParams, notice = typeof key === 'string' && Object.hasOwn(applicationListingNotices, key) ? applicationListingNotices[key] : null;
  const success = typeof key === 'string' && listingNoticeSucceeded(key), canList = listing.block === null || listing.listed;
  return <AppShell active="apps" title={app.name} description="What people read about your app, and who can find it." actions={back}>
    {notice && <p className={`context-alert${success ? ' context-success' : ''}`} role={success ? 'status' : 'alert'}>{notice}</p>}
    <div className="context-grid"><SurfaceCard title="Public directory">
      <p><StatusBadge tone={state.tone}>{state.label}</StatusBadge></p>
      <p>{state.detail}{listing.shown && <> <Link className="text-link" href="/directory" prefetch={false}>See the public directory</Link></>}</p>
      {listing.changedAt && <p className="hero-note">Last changed <LocalTime value={listing.changedAt} />{listing.changedAutomatically ? ', automatically' : ''}.</p>}
    </SurfaceCard>
    <SurfaceCard title="Description and listing">
      {data.canChange ? <ActionForm key={listing.version} className="context-form" action={`/apps/manage/${app.id}/listing/action`} method="post" pendingLabel="Saving…">
        <input type="hidden" name="expectedVersion" value={listing.version} />
        <label htmlFor="listing-description">Short description</label>
        <textarea id="listing-description" name="description" rows={4} minLength={10} maxLength={280} defaultValue={listing.description ?? ''} aria-describedby="listing-description-help" />
        <small id="listing-description-help">10 to 280 characters. Say what people can do with the app. Signed-in people who can see the app read this in their app list.</small>
        <label htmlFor="listing-category">Category</label>
        <select id="listing-category" name="category" defaultValue={listing.category ?? ''} aria-describedby="listing-category-help">
          <option value="">No category</option>
          {Object.entries(applicationCategories).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
        <small id="listing-category-help">People can look through the directory by category, and see other apps in the same one.</small>
        {canList ? <>
          <label htmlFor="listing-choice">Public directory</label>
          <select id="listing-choice" name="listed" defaultValue={String(listing.listed)} aria-describedby="listing-choice-help">
            <option value="false">Do not list this app</option><option value="true">List this app</option>
          </select>
          <small id="listing-choice-help">When listed, anyone can read the app’s name, client ID, descriptions, category, logo, pictures, link and whether it takes new members, without signing in{listing.openToEveryone ? '' : ', whenever AccessLobby opens the directory to visitors'}. Copies made by other sites may remain after you stop listing it.</small>
        </> : <input type="hidden" name="listed" value="false" />}
        <button className="button button-primary" type="submit">Save</button>
      </ActionForm> : <p>{app.status === 'cancelled' ? 'Resubmit this request to change its description.' : 'This app’s listing cannot be changed.'}</p>}
    </SurfaceCard></div>
    <div className="listing-sections">{(data.canChange || pictures.items.length > 0) && <SurfaceCard title="Pictures">
      <p>{pictures.blocked ? <>AccessLobby took this app’s pictures down, so people do not see them and new ones cannot be added. If you think this is wrong, <Link className="text-link" href="/help#support">contact AccessLobby support</Link>.</>
        : listing.shown ? 'People see these on your app’s page in the directory.' : 'People see these on your app’s page while the app is listed.'}</p>
      {pictures.items.length > 0 && <ul className="picture-list">{pictures.items.map((picture, index) => <li key={picture.id}>
        {/* eslint-disable-next-line @next/next/no-img-element -- already small, and private until the app is listed */}
        <img src={`/apps/manage/${app.id}/pictures/${picture.id}`} alt="" width={picture.width} height={picture.height} loading="lazy" />
        <p>{picture.description}</p>
        {data.canChange && <ActionForm action={`/apps/manage/${app.id}/listing/remove-picture`} method="post" pendingLabel="Removing…">
          <input type="hidden" name="picture" value={picture.id} />
          <button className="button button-secondary button-compact" type="submit" aria-label={`Remove picture ${index + 1}`} data-confirm={`Remove this picture? It shows: ${picture.description}`}>Remove</button>
        </ActionForm>}</li>)}</ul>}
      {data.canChange && !pictures.blocked && (pictures.items.length >= pictures.limit
        ? <p className="hero-note">Your app has {pictures.limit} pictures, the most it can have. Remove one to add another.</p>
        : <ActionForm key={pictures.items.length} className="context-form" action={`/apps/manage/${app.id}/listing/pictures`} method="post" encType="multipart/form-data" pendingLabel="Adding picture…">
          <PictureField />
          <label htmlFor="app-picture-description">What does this picture show?</label>
          <input id="app-picture-description" name="description" required minLength={10} maxLength={280} aria-describedby="app-picture-description-help" />
          <small id="app-picture-description-help">10 to 280 characters. People who cannot see the picture hear this instead. Do not show anyone’s personal details, and add only pictures you may use.</small>
          <button className="button button-primary" type="submit">Add picture</button>
          <small>You can add up to {pictures.limit} pictures.</small>
        </ActionForm>)}
    </SurfaceCard>}
    {data.canChange && <SurfaceCard title="Long description">
      {long.origin === 'ai' ? <><p><StatusBadge tone="neutral">Written by AI</StatusBadge></p>
        <p>AI wrote this from public information. Check that it is right, then accept it as it is or save your own changes. The label goes either way. Until then{listing.shown ? ' the public sees' : ', while your app is listed, the public sees'} the text with the label.</p>
        <ActionForm action={`/apps/manage/${app.id}/listing/long-description`} method="post" pendingLabel="Saving…">
          <input type="hidden" name="action" value="accept" /><input type="hidden" name="expectedVersion" value={long.version} />
          <button className="button button-primary" type="submit">Accept as it is</button>
        </ActionForm></>
        : long.text ? <p>{listing.shown ? 'The public reads this on your app’s page.' : 'People read this on your app’s page while the app is listed.'}</p>
        : <p>{long.waiting ? 'AI will research your app and write this from public information. It appears here and on your app’s page, marked “Written by AI”. You can also write it yourself now.'
          : long.origin === null && !listing.listed && long.aiAvailable ? 'Once you list the app, AI can write this from public information. You can also write it yourself.' : 'There is no long description. Your app’s page shows the short one.'}</p>}
      <ActionForm key={long.version} className="context-form" action={`/apps/manage/${app.id}/listing/long-description`} method="post" pendingLabel="Saving…">
        <input type="hidden" name="action" value="save" /><input type="hidden" name="expectedVersion" value={long.version} />
        <label htmlFor="long-description">Long description</label>
        <textarea id="long-description" name="text" rows={long.text ? 12 : 5} maxLength={4000} defaultValue={long.text ?? ''} aria-describedby="long-description-help" />
        <small id="long-description-help">40 to 4,000 characters. Leave an empty line between paragraphs. Save it empty to have no long description.</small>
        <button className={`button ${long.origin === 'ai' ? 'button-secondary' : 'button-primary'}`} type="submit">Save my text</button>
      </ActionForm>
      {long.sources.length > 0 && <><h3>Pages the AI used</h3><ul>{long.sources.map(source => <li key={source.url}><a className="text-link" href={source.url} rel="nofollow noreferrer">{source.title}</a> ({new URL(source.url).hostname})</li>)}</ul></>}
    </SurfaceCard>}</div>
  </AppShell>;
}
