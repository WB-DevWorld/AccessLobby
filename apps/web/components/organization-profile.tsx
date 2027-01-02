import { notLegalOwner, whySecondOwner } from '@/lib/second-owner';
import { ActionForm } from '@/components/action-form';
import { OwnNameField } from '@/components/member-name';
import { AvailabilityPanel, DataRow, StatusBadge, SurfaceCard } from '@/components/ui';
import { organizationTypeLabel, organizationTypeOptions, typeStatusDetails, typeStatusLabels, type OrganizationProfile } from '@/lib/organization-profile';

/** Optional type select and category input shared by the create and owner forms. */
function OrganizationTypeFields({ prefix, profile }: { prefix: string; profile?: Pick<OrganizationProfile, 'organizationType' | 'businessCategory'> }) {
  return <>
    <label htmlFor={`${prefix}-type`}>Organization type (optional)</label>
    <select id={`${prefix}-type`} name="organizationType" defaultValue={profile?.organizationType ?? ''} aria-describedby={`${prefix}-type-help`}>
      <option value="">Not set</option>
      {organizationTypeOptions.map(option => <option key={option.code} value={option.code}>{option.label}</option>)}
    </select>
    <p id={`${prefix}-type-help`} className="hero-note">What kind of organization this is. It is shared with apps you use and shown as self-described.</p>
    <details className="information-details"><summary>What do these types mean?</summary>
      <dl>{organizationTypeOptions.map(option => <div key={option.code}><dt>{option.label}</dt><dd>{option.hint}</dd></div>)}</dl>
      <p>Roles such as supplier, seller or logistics partner are set in each app, not here.</p>
    </details>
    <label htmlFor={`${prefix}-category`}>Business category (optional)</label>
    <input id={`${prefix}-category`} name="businessCategory" type="text" maxLength={80} defaultValue={profile?.businessCategory ?? ''}
      aria-describedby={`${prefix}-category-help`} />
    <p id={`${prefix}-category-help`} className="hero-note">What the organization does, for example “Salon” or “Hardware retail”. 2–80 characters.</p>
  </>;
}

/** With `clientId` the person comes back to that app's choice page (ORG-005). `suggestedType` is only preselected. */
export function OrganizationCreateForm({ suggestedName, clientId, suggestedType = null }: {
  suggestedName: string | null; clientId?: string; suggestedType?: OrganizationProfile['organizationType'] }) {
  return <ActionForm action="/organizations/create/action" method="post" className="context-form">
    {clientId && <input type="hidden" name="clientId" value={clientId} />}
    <label htmlFor="organization-name">Organization name</label>
    <input id="organization-name" name="name" type="text" minLength={2} maxLength={120} required />
    <OwnNameField id="organization-own-name" name="memberName" suggested={suggestedName} />
    <OrganizationTypeFields prefix="organization-create" profile={{ organizationType: suggestedType, businessCategory: null }} />
    <p className="hero-note">Every organization needs two owners. Add a second owner, such as a cofounder, within 90 days. Otherwise the organization is frozen until you do. Once it has three people, it also needs two administrators within 30 days, or it cannot add apps. Owners after the first count as administrators here.</p>
    <p className="hero-note">{whySecondOwner} {notLegalOwner}</p>
    <button className="button button-primary" type="submit">Create organization</button>
  </ActionForm>;
}

/** Truthful display: the badge reads "Verified" only for a verified status. */
export function OrganizationProfileCard({ id, profile, owner }: { id: string; profile: OrganizationProfile | null; owner: boolean }) {
  if (!profile) return <AvailabilityPanel title="Organization type could not be checked" description="Refresh before relying on or changing the organization type." />;
  const status = profile.typeStatus;
  return <SurfaceCard title="Organization type">
    <dl>
      <DataRow label="Type">{organizationTypeLabel(profile.organizationType)}{' '}
        {profile.organizationType && <StatusBadge tone={status === 'verified' ? 'success' : status === 'rejected' ? 'warning' : 'neutral'}>{typeStatusLabels[status]}</StatusBadge>}</DataRow>
      <DataRow label="Business category">{profile.businessCategory ?? 'Not set'}</DataRow>
    </dl>
    {profile.organizationType && status === 'self_described' &&
      <p className="hero-note">Self-described means an organization owner chose this type. AccessLobby has not verified it.</p>}
    {profile.organizationType && status !== 'self_described' && <p className="hero-note">{typeStatusDetails[status]}</p>}
    {owner ? <details className="information-details"><summary>Change type or category</summary>
      <ActionForm action={`/organizations/${id}/profile/action`} method="post" className="context-form" pendingLabel="Saving…">
        <input type="hidden" name="expectedType" value={profile.organizationType ?? ''} />
        <input type="hidden" name="expectedCategory" value={profile.businessCategory ?? ''} />
        <OrganizationTypeFields prefix="organization-profile" profile={profile} />
        <p className="hero-note">Only owners can change these. Changing the type marks it as self-described again{status === 'self_described' ? '' : ' and ends the check'}.</p>
        <button className="button button-secondary" type="submit">Save organization type</button>
      </ActionForm>
    </details> : <p className="hero-note">Only organization owners can change the type and category.</p>}
  </SurfaceCard>;
}
