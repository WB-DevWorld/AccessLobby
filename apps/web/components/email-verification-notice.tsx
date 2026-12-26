import { currentEmailVerification, emailVerificationHref } from '@/lib/email-verification';

/** Shown only when the signed token says the email is not verified. */
export async function EmailVerificationNotice() {
  if (await currentEmailVerification() !== 'unverified') return null;
  return <div className="context-alert email-notice" role="note"><p><strong>Verify your email.</strong> Some apps need it before they let you in.</p>
    {/* Document navigation: an OIDC start is never prefetched by the client router. */}
    <a className="text-link" href={emailVerificationHref}>Verify email</a></div>;
}
