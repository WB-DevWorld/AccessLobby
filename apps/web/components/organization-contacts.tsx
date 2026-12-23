import { ActionForm } from '@/components/action-form';
import { LocalTime } from '@/components/local-time';
import { AvailabilityPanel, DataRow, SurfaceCard } from '@/components/ui';
import { contactLabel, organizationContactKinds } from '@/lib/organization-contacts';
import type { OrganizationContact } from '@/lib/organization-workspace';

/** ORG-002, for owners and administrators. `contacts` is null when they could not be read. */
export function OrganizationContactsCard({ id, contacts }: { id: string; contacts: OrganizationContact[] | null }) {
  if (!contacts) return <AvailabilityPanel title="Contacts could not be checked" description="Refresh before relying on or changing them." />;
  return <SurfaceCard title="Contacts">
    <p>Who AccessLobby should reach about this organization. Use a shared mailbox where you can, so it still works when someone leaves.</p>
    <dl>{organizationContactKinds.map(({ kind, label }) => {
      const contact = contacts.find(item => item.kind === kind);
      return <DataRow key={kind} label={label}>{contact ? <>{contactLabel(contact)}<br /><small>Changed <LocalTime value={contact.updatedAt} dateOnly /></small></> : 'Not set'}</DataRow>;
    })}</dl>
    {organizationContactKinds.map(({ kind, label, hint }) => {
      const contact = contacts.find(item => item.kind === kind), prefix = `contact-${kind}`;
      return <details className="information-details" key={kind}><summary>{contact ? 'Change' : 'Add'} {label.toLowerCase()} contact</summary>
        <ActionForm action={`/organizations/${id}/contacts/action`} method="post" className="context-form">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="expectedName" value={contact?.name ?? ''} /><input type="hidden" name="expectedEmail" value={contact?.email ?? ''} />
          <p className="hero-note">{hint}</p>
          <label htmlFor={`${prefix}-email`}>{label} email address</label>
          <input id={`${prefix}-email`} name="email" type="email" required maxLength={254} autoComplete="off" autoCapitalize="none" spellCheck={false} defaultValue={contact?.email ?? ''} />
          <label htmlFor={`${prefix}-name`}>Person or team (optional)</label>
          <input id={`${prefix}-name`} name="name" type="text" minLength={2} maxLength={80} autoComplete="off" defaultValue={contact?.name ?? ''} />
          <div className="context-actions">
            <button className="button button-primary" type="submit" name="intent" value="save">Save {label.toLowerCase()} contact</button>
            {contact && <button className="button button-secondary" type="submit" name="intent" value="remove"
              data-confirm={`Remove the ${label.toLowerCase()} contact, ${contactLabel(contact)}?`}>Remove</button>}
          </div>
        </ActionForm>
      </details>;
    })}
    <p className="hero-note">Owners and administrators here, and AccessLobby’s operators, can see these contacts. We have not confirmed the addresses. A contact gets no access to the organization.</p>
  </SurfaceCard>;
}
