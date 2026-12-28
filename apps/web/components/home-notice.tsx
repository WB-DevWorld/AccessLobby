import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { AvailabilityPanel } from '@/components/ui';
import { SharedSignOutForm } from '@/components/sign-out-choices';
import { KeptFormNotice } from '@/components/kept-form-notice';
import { loginHref, loginReturnDestination, sealedLoginReturn } from '@/lib/auth-return';

const errors: Record<string, { title: string; description: string }> = {
  shared_logout_unavailable: { title: 'You are signed out of this app', description: 'Shared sign-out could not finish. Shared AccessLobby sign-in may still be active in this browser. Try shared sign-out again now or when the service is available.' },
  issuer_unavailable: { title: 'Sign-in is temporarily unavailable', description: 'Please try again in a moment.' },
  registration_unavailable: { title: 'Account creation is not open here yet', description: 'Existing invited users can still sign in.' },
  account_unavailable: { title: 'Your account could not be checked', description: 'Please try again later. Your account information has not been changed.' },
  account_restricted: { title: 'This account cannot continue', description: 'AccessLobby has restricted this account, so it cannot be used right now. Get help if you think this is a mistake, or sign in as another person.' },
  sign_in_ended: { title: 'This sign-in was already ended', description: 'This browser still held a sign-in that has ended. Enter your password to start a new one.' },
  login_failed: { title: 'Sign-in could not be completed', description: 'Start sign-in again to continue.' },
};

const notices: Record<string, { title: string; description: string }> = {
  session_ended: { title: 'Your session ended', description: 'Sign in again to continue. If you were saving a change, it was not saved. Repeat it after you sign in.' },
  action_not_saved: { title: 'Your change was not saved', description: 'Your session ended before AccessLobby could save it, so nothing was changed. Sign in again, check the page and repeat the change if you still need it.' },
};
const single = (value: unknown) => typeof value === 'string' ? value : undefined;

/** Fixed copy for known codes only. A return destination is accepted only from the sign-in allowlists. */
export function NoticeAction({ code, returnTo }: { code: string; returnTo?: string }) {
  if (code === 'shared_logout_unavailable') return <SharedSignOutForm />;
  if (code === 'account_restricted') return <Link className="text-link" href="/help#support">Get help</Link>;
  // Only a fresh password starts a new issuer session; plain sign-in would loop.
  if (code === 'sign_in_ended') return <a className="button button-primary" href="/auth/login?intent=switch">Sign in with your password</a>;
  if (code !== 'session_ended' && code !== 'action_not_saved') return null;
  const destination = sealedLoginReturn(returnTo);
  return <><KeptFormNotice /><a className="button button-primary" href={loginHref(destination)}>
    {destination ? `Sign in and return to ${loginReturnDestination(destination)}` : 'Sign in again'}</a>
    {/* Explicit sign-out is where an ended session's cookie is cleared; reads never write cookies. */}
    <Link className="text-link" href="/sign-out">Sign out instead</Link></>;
}

/** Only known codes render, with fixed copy. Unknown or repeated parameters are ignored. */
export function HomeNotice({ error, notice, returnTo }: { error?: unknown; notice?: unknown; returnTo?: unknown }) {
  const errorCode = single(error), noticeCode = single(notice);
  const code = errorCode && Object.hasOwn(errors, errorCode) ? errorCode : noticeCode && Object.hasOwn(notices, noticeCode) ? noticeCode : undefined;
  if (!code) return null;
  const content = errors[code] ?? notices[code]!;
  return <div className="public-alert" role="alert"><AvailabilityPanel {...content} action={<NoticeAction code={code} returnTo={single(returnTo)} />} /></div>;
}
