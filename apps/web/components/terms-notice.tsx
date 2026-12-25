import Link from 'next/link';
import { readAccountTerms } from '@/lib/account-terms';
import { termsPage, type AccountTerms } from '@/lib/terms-acceptance';

/** LEG-003: asks once for each published version. It blocks nothing, and shows nothing when the terms could not be read. */
export function TermsNotice({ terms }: { terms: AccountTerms | null }) {
  if (!terms?.current || terms.acceptedAt) return null;
  return <div className="context-alert terms-notice" role="status"><strong>{terms.accepted.length ? 'Our terms have changed' : 'Please read our terms'}</strong>
    <p>{terms.accepted.length ? 'See what is new and tell us whether you agree.' : 'Read the terms of service and tell us whether you agree.'}</p>
    <Link className="button button-primary" href={termsPage}>Read the terms</Link></div>;
}
export async function AccountTermsNotice() { return <TermsNotice terms={await readAccountTerms()} />; }
