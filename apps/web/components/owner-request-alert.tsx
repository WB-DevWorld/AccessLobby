import Link from 'next/link';
import type { CurrentPerson } from '@/lib/current-identity-model';

const texts = {
  asked: { title: 'Someone asks to become an owner of', text: 'An administrator says that the owners cannot be reached. If that is wrong, you can stop the request.' },
  ended: { title: 'You are back at', text: 'Someone asked to become an owner because you could not be reached. Your sign-in stopped that request. You are still an owner.' },
  new_owner: { title: 'There is a new owner at', text: 'You could not be reached, so an administrator became an owner too. You are still an owner and can undo this.' },
};
/** OWN-003: tells an owner who came back, and the other administrators, about a request for a new owner. */
export function OwnerRequestAlert({ person, organizationId }: { person: CurrentPerson; organizationId?: string }) {
  const about = person.ownerRequest;
  if (!about || organizationId && organizationId !== about.organizationId) return null;
  const { title, text } = texts[about.state];
  return <div className="context-alert" role={about.state === 'ended' ? 'status' : 'alert'}><strong>{title} {about.organizationName}</strong>
    <p>{text}</p>
    <Link className="button button-primary" href={`/organizations/${about.organizationId}/new-owner`}>{about.state === 'ended' ? 'See what happened' : 'Review the request'}</Link></div>;
}
