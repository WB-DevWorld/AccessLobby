import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { RetryButton } from '@/components/retry-button';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { auditPageHref } from '@/lib/audit-tools';
import { legalLinkDefaults, legalLinksNotices, parseAdminLegalLinks, type LegalDocument } from '@/lib/legal-links';
import { adminTermsNotices, adminTermsPath, parseAdminTerms } from '@/lib/terms-acceptance';
import { AdminAccessState, AdminDate, AdminFrame, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Legal links · Operator console' };
const labels: Record<LegalDocument, string> = { privacy: 'Privacy notice', terms: 'Terms of service' };

export default async function AdminLegalLinks({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/legal" context={context} />;
  const [detail, terms] = await Promise.all([getAdminData('/v1/admin/legal-links', parseAdminLegalLinks), getAdminData(adminTermsPath, parseAdminTerms)]);
  if (!detail) return <AdminFrame active="legal" title="Legal links" description="Where the privacy notice, terms and support contact are hosted.">
    <AvailabilityPanel title="Legal links unavailable" description="Try loading this page again." action={<RetryButton />} />
  </AdminFrame>;
  const key = (await searchParams).notice;
  const notice = typeof key === 'string' && Object.hasOwn(legalLinksNotices, key) ? legalLinksNotices[key] : null;
  const termsNotice = typeof key === 'string' && Object.hasOwn(adminTermsNotices, key) ? adminTermsNotices[key] : null;
  const newest = terms?.versions[0];
  const canEdit = context.access.capabilities.activateApplications && detail.canManage;
  return <AdminFrame active="legal" title="Legal links" description="Where the privacy notice, terms and support contact are hosted.">
    <Link className="text-link" href={auditPageHref({ targetType: 'legal_link' })}>Legal link history</Link>
    {notice && <p className="context-alert" role={key === 'saved' || key === 'unchanged' ? 'status' : 'alert'}>{notice}</p>}
    {termsNotice && <p className="context-alert" role={termsNotice.role}>{termsNotice.text}</p>}
    <section className="context-grid" aria-label="Current legal links">
      {(['privacy', 'terms'] as const).map(document => {
        const stored = detail.documents[document], effective = detail.effective[document];
        return <SurfaceCard key={document} title={labels[document]}><dl className="admin-detail">
          <DataRow label="Shown as">{effective.anchorText}</DataRow>
          <DataRow label="Links to"><code>{effective.url}</code></DataRow>
          <DataRow label="Source">{effective.source === 'configured' ? 'Externally hosted page' : 'Repository draft (default)'}</DataRow>
          {stored.needsReview && <DataRow label="Stored value">Needs review; the default is shown instead</DataRow>}
          {stored.updatedAt && <DataRow label="Last updated"><AdminDate value={stored.updatedAt} /></DataRow>}
          {stored.reference && <DataRow label="Change reference" mono>{stored.reference}</DataRow>}
        </dl></SurfaceCard>;
      })}
    </section>
    <section className="context-grid" aria-label="Current support contact">
      <SurfaceCard title="Support contact"><dl className="admin-detail">
        {detail.effective.support ? <>
          <DataRow label="Shown as">{detail.effective.support.url.startsWith('mailto:') ? detail.effective.support.url.slice(7) : detail.effective.support.anchorText}</DataRow>
          <DataRow label="Links to"><code>{detail.effective.support.url}</code></DataRow>
        </> : <DataRow label="Status">Not set. Help pages tell people to contact the app or organization that gave them access.</DataRow>}
        {detail.documents.support.needsReview && <DataRow label="Stored value">Needs review; no support contact is shown</DataRow>}
        {detail.documents.support.updatedAt && <DataRow label="Last updated"><AdminDate value={detail.documents.support.updatedAt} /></DataRow>}
        {detail.documents.support.reference && <DataRow label="Change reference" mono>{detail.documents.support.reference}</DataRow>}
      </dl></SurfaceCard>
    </section>
    <SurfaceCard title="Change legal links">
      {!canEdit ? <p>Changing legal links requires an application operator grant.</p> :
        <ActionForm className="context-form" method="post" action="/admin/legal/action" pendingLabel="Saving legal links…">
          <input type="hidden" name="expectedVersion" value={detail.version} />
          {(['privacy', 'terms'] as const).map(document => <fieldset key={document}>
            <legend>{labels[document]}</legend>
            <label htmlFor={`${document}-url`}>Page address (HTTPS)</label>
            <input id={`${document}-url`} type="url" name={`${document}Url`} defaultValue={detail.documents[document].url ?? ''} maxLength={2048}
              autoCapitalize="none" spellCheck={false} placeholder={legalLinkDefaults[document].url} aria-describedby={`${document}-url-help`} />
            <small id={`${document}-url-help`}>The public page that hosts the published {labels[document].toLowerCase()}. Leave blank to use the text on this website.</small>
            <label htmlFor={`${document}-text`}>Link text</label>
            <input id={`${document}-text`} name={`${document}AnchorText`} defaultValue={detail.documents[document].anchorText ?? ''} maxLength={80}
              placeholder={legalLinkDefaults[document].anchorText} aria-describedby={`${document}-text-help`} />
            <small id={`${document}-text-help`}>Plain text, 2 to 80 characters. Leave blank for “{legalLinkDefaults[document].anchorText}”.</small>
          </fieldset>)}
          <fieldset>
            <legend>Support contact</legend>
            <label htmlFor="support-url">Email address or page address (HTTPS)</label>
            <input id="support-url" name="supportUrl" defaultValue={detail.documents.support.url?.replace(/^mailto:/, '') ?? ''} maxLength={2048}
              autoCapitalize="none" spellCheck={false} placeholder="support@accesslobby.com" aria-describedby="support-url-help" />
            <small id="support-url-help">Where people get help with their AccessLobby account, including deletion requests. Shown on help, recovery, email verification and privacy pages. Leave blank to remove it.</small>
            <label htmlFor="support-text">Link text for a page address</label>
            <input id="support-text" name="supportAnchorText" defaultValue={detail.documents.support.anchorText ?? ''} maxLength={80}
              placeholder="Contact support" aria-describedby="support-text-help" />
            <small id="support-text-help">Used only for a page address; an email address is shown as itself. Leave blank for “Contact support”.</small>
          </fieldset>
          <label htmlFor="legal-reference">Change reference</label>
          <input id="legal-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} />
          <button className="button button-primary" type="submit" data-confirm="Save these legal links for every AccessLobby page?">Save legal links</button>
        </ActionForm>}
      <details className="information-details"><summary>Where these links appear</summary><p>The website footer, the home page next to sign-in and account creation, the privacy information page, and the stable addresses /legal/privacy and /legal/terms, which redirect to the current page. Connected apps can read the same links from the public API. Each change is recorded in operator history.</p></details>
    </SurfaceCard>
    <SurfaceCard id="terms-versions" title="Terms people agree to">
      {!terms ? <><p>The published versions could not be loaded. Nothing was changed.</p><RetryButton /></> : <>
        {!newest ? <p>No version is published, so nobody is asked to agree to anything. Publish the first one when the lawyer-reviewed terms and privacy notice are online.</p> :
          <dl className="admin-detail">{terms.versions.map((item, index) => <DataRow key={item.version} label={`Version ${item.version}${index === 0 ? ' (current)' : ''}`}>
            <AdminDate value={item.publishedAt} /> · {item.people} {item.people === 1 ? 'person' : 'people'} agreed · {item.changes}</DataRow>)}</dl>}
        <Link className="text-link" href={auditPageHref({ targetType: 'terms_version' })}>Publication history</Link>
        {!canEdit ? <p>Publishing a version requires an application operator grant.</p> : !terms.pagesReady ?
          <p>Before you can publish a version, save the addresses of the reviewed terms and privacy notice above. The drafts in the repository cannot be published.</p> :
          <ActionForm className="context-form" method="post" action="/admin/legal/terms/action" pendingLabel="Publishing…"
            confirmMessage="Publish this version? Everyone is asked to agree to it, and it cannot be taken back or changed.">
            <input type="hidden" name="previous" value={newest?.version ?? ''} />
            <label htmlFor="terms-version">New version</label>
            <input id="terms-version" name="version" required maxLength={40} pattern="[A-Za-z0-9][A-Za-z0-9.\-]{0,39}" autoCapitalize="none" spellCheck={false} aria-describedby="terms-version-help" />
            <small id="terms-version-help">The version written on the page itself, for example 1.0. The two addresses above are saved with it.</small>
            <label htmlFor="terms-changes">What is new</label>
            <textarea id="terms-changes" name="changes" required minLength={10} maxLength={500} rows={3} aria-describedby="terms-changes-help" />
            <small id="terms-changes-help">People read this before they agree. One paragraph, 10 to 500 characters.</small>
            <label htmlFor="terms-reference">Change reference</label>
            <input id="terms-reference" name="reference" required minLength={4} maxLength={120} pattern="[A-Za-z0-9._:\/\-]{4,120}" autoCapitalize="none" spellCheck={false} />
            <button className="button button-primary" type="submit">Publish this version</button>
          </ActionForm>}
        <details className="information-details"><summary>What happens when you publish</summary><p>People see a notice when they open their AccessLobby account, and each answer is kept with the version and the date. Nobody is locked out while they have not answered. People who only use other apps are not asked until they open their account.</p></details>
      </>}
    </SurfaceCard>
  </AdminFrame>;
}
