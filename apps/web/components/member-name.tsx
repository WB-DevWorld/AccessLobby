import { cache } from 'react';
import { ActionForm } from '@/components/action-form';
import { SurfaceCard } from '@/components/ui';
import { identityApi } from '@/lib/current-identity';
import { initials, loadMemberNames, memberNameBatch, shortPersonId } from '@/lib/member-names';
import type { MemberListVisibility } from '@/lib/organization-workspace';

const names = cache((organizationId: string) => memberNameBatch(organizationId, identityApi));
const options = cache((organizationId: string) => loadMemberNames(organizationId, null, identityApi));

/** A known name. The short ID stays beside it: anyone can type any name. */
export function MemberLabel({ id, name }: { id: string; name: string | null }) {
  return <span className="member-name"><span className="member-initials" aria-hidden="true">{name ? initials(name) : '?'}</span>
    <span><strong>{name ?? 'Name not shared'}</strong> <small title={id}>ID {shortPersonId(id)}</small></span></span>;
}
/** NAM-001: a member's name inside a sentence. All names on a page are read in one call. */
export async function MemberName({ organizationId, id }: { organizationId: string; id: string }) {
  const name = await names(organizationId)(id);
  return <span className="member-inline"><strong>{name ?? 'Name not shared'}</strong> <small title={id}>(ID {shortPersonId(id)})</small></span>;
}
export const memberNameText = (organizationId: string, id: string) => names(organizationId)(id);

/** An AccessLobby ID field that also offers the organization's named members. */
export async function MemberIdField({ organizationId, id, name = 'personId', defaultValue }: { organizationId: string; id: string; name?: string; defaultValue?: string }) {
  const people = await options(organizationId), list = `${id}-people`;
  return <><input id={id} name={name} required pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}" autoComplete="off" defaultValue={defaultValue}
    list={people.length ? list : undefined} aria-describedby={people.length ? `${id}-hint` : undefined} />
  {people.length > 0 && <><datalist id={list}>{people.map(item => <option key={item.personId} value={item.personId}>{item.name}</option>)}</datalist>
    <small id={`${id}-hint`}>Type a name and choose the person, or paste an ID.</small></>}</>;
}

/** Shared by the forms that ask for the person's own name. */
export function OwnNameField({ id, name, suggested, required }: { id: string; name: string; suggested: string | null; required?: boolean }) {
  return <>
    <label htmlFor={id}>Your name for this organization{required ? '' : ' (optional)'}</label>
    <input id={id} name={name} type="text" minLength={2} maxLength={80} autoComplete="name" required={required} defaultValue={suggested ?? ''} aria-describedby={`${id}-help`} />
    <p id={`${id}-help`} className="hero-note">Members see this name beside yours in lists. You can change or remove it at any time, and it goes when you leave.</p>
  </>;
}

export function OwnNameCard({ id, ownName, suggested }: { id: string; ownName: string | null; suggested: string | null }) {
  const form = <ActionForm action={`/organizations/${id}/names/action`} method="post" className="context-form" pendingLabel="Saving…">
    <OwnNameField id="own-name" name="name" suggested={ownName ?? suggested} required />
    <div className="context-actions">
      <button className={`button ${ownName ? 'button-secondary' : 'button-primary'}`} type="submit" name="intent" value="save">{ownName ? 'Save name' : 'Show my name'}</button>
      {ownName && <button className="button button-secondary" type="submit" name="intent" value="remove" formNoValidate
        data-confirm="Remove your name here? Others will then see only part of your ID.">Remove my name</button>}
    </div>
  </ActionForm>;
  if (ownName) return <details className="information-details"><summary>Your name here: {ownName}</summary>{form}</details>;
  return <SurfaceCard title="Show your name to your team"><p>Right now other members see only part of your ID.</p>{form}</SurfaceCard>;
}

export function MemberListVisibilityForm({ id, visibleTo }: { id: string; visibleTo: MemberListVisibility }) {
  return <details className="information-details"><summary>Who sees this list: {visibleTo === 'everyone' ? 'every member' : 'owners and administrators'}</summary>
    <ActionForm action={`/organizations/${id}/names/action`} method="post" className="context-form" pendingLabel="Saving…">
      <input type="hidden" name="intent" value="visibility" />
      <fieldset className="choice-group"><legend>Who can see all members?</legend>
        <label><input type="radio" name="visibleTo" value="everyone" defaultChecked={visibleTo === 'everyone'} /> Every member</label>
        <label><input type="radio" name="visibleTo" value="managers" defaultChecked={visibleTo === 'managers'} /> Only owners and administrators. Other members see them, their team leads and themselves.</label>
      </fieldset>
      <button className="button button-secondary" type="submit">Save</button>
    </ActionForm>
  </details>;
}
