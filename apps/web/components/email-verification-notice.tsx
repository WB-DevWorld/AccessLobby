import { currentEmailVerification, emailVerificationHref } from '@/lib/email-verification';

/** Shown only when the signed token says the email is not verified. */
export async function EmailVerificationNotice() {
  if (await currentEmailVerification() !== 'unverified') return null;
  return <div className="context-alert" role="note"><strong>Verify your email</strong>
    <p>Some apps do not let you in until your email is verified. It takes about a minute.</p>
    {/* Document navigation: an OIDC start is never prefetched by the client router. */}
    <a className="button button-primary" href={emailVerificationHref}>Verify email</a></div>;
}
