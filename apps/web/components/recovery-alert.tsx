import Link from 'next/link';
import type { CurrentPerson } from '@/lib/current-identity-model';
import { recoveryKeyPage } from '@/lib/account-recovery';

/** REC-001: the warning reaches every signed-in session, because the old email address may be out of reach. */
export function RecoveryAlert({ person }: { person: CurrentPerson }) {
  if (!person.accountRecoveryOpen) return null;
  return <div className="context-alert" role="alert"><strong>Someone asked to recover your account</strong>
    <p>They used your recovery key and want to change your email address. If this was not you, stop it now.</p>
    <Link className="button button-primary" href={recoveryKeyPage}>Review the request</Link></div>;
}
