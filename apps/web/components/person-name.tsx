import Link from 'next/link';
import { initials, personText, rememberedPersonName, shortPersonId } from '@/lib/person-names';

/** Every page shows a person with these (NAM-002): the name first, part of the ID small beside it because two
 * people can have one name, and the whole ID only as a tooltip. `missing` says why there is no name. */
type Shown = { id: string; name: string | null; missing: string };

/** For lists: initials, name, short ID. */
export function PersonLabel({ id, name, missing }: Shown) {
  return <span className="member-name"><span className="member-initials" aria-hidden="true">{name ? initials(name) : '?'}</span>
    <span><strong>{name ?? missing}</strong> <small title={id}>ID {shortPersonId(id)}</small></span></span>;
}
/** For sentences and details, with a link to the person's record where there is one. */
export function PersonInline({ id, name, missing, href }: Shown & { href?: string }) {
  const shown = <strong>{name ?? missing}</strong>;
  return <span className="member-inline">{href ? <Link className="text-link" href={href}>{shown}</Link> : shown} <small title={id}>(ID {shortPersonId(id)})</small></span>;
}

/** Operator console only: the name came with the answer this page already loaded, so it needs no call. */
export function OperatorPerson({ id, link = true }: { id: string; link?: boolean }) {
  return <PersonInline id={id} name={rememberedPersonName(id)} missing="No name known" href={link ? `/admin/people/${id}` : undefined} />;
}
export const operatorPersonText = (id: string) => personText(id, rememberedPersonName(id));
