import Link from 'next/link';
import { AvailabilityPanel, StatusBadge, SurfaceCard } from '@/components/ui';
import { signInActionHref } from '@/lib/sign-in-actions';
import { hasSecondStep, type SignInCredential, type SignInMethods } from '@/lib/sign-in-methods';

function Added({ value }: { value: string | null }) {
  return value ? <>Added <time dateTime={value}>{new Date(value).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })}</time></> : null;
}

/** One person's own credentials. Remove opens the engine's confirmation page; nothing is removed from here. */
function CredentialList({ items, fallback, noun }: { items: SignInCredential[]; fallback: string; noun: string }) {
  if (!items.length) return null;
  return <ul className="sign-in-method-list" aria-label={`Your ${noun}`}>
    {items.map(item => <li key={item.id}>
      <span><strong>{item.label ?? fallback}</strong>{' '}<span className="sign-in-method-meta"><Added value={item.createdAt} />
        {item.remainingCodes !== null && <> · {item.remainingCodes} left</>}</span></span>
      {/* Document navigation: an OIDC start is never prefetched by the client router. */}
      <a className="text-link" href={signInActionHref('remove', item.id)} aria-label={`Remove ${item.label ?? fallback}`}>Remove</a>
    </li>)}
  </ul>;
}

/** The one thing to do next, at the top: turn it on, then keep a way back in. */
function TwoStepOverview({ methods }: { methods: SignInMethods }) {
  if (!hasSecondStep(methods)) return <div className="two-step-overview two-step-overview-off" role="region" aria-labelledby="two-step-overview-title">
    <p className="two-step-status"><span className="two-step-dot" aria-hidden="true" />Two-step sign-in is off</p>
    <h3 id="two-step-overview-title">Make a stolen password useless</h3>
    <p>Right now your password is the only thing keeping others out of your account and every app you use with it. With two-step sign-in you also confirm it is you with your phone or a security key.</p>
    <div className="context-actions">
      <a className="button button-primary" href={signInActionHref('add-authenticator-app')} aria-describedby="two-step-overview-hint">Turn on two-step sign-in</a>
      <a className="button button-secondary" href={signInActionHref('add-security-key')}>Use a security key instead</a>
    </div>
    <p className="two-step-hint" id="two-step-overview-hint">Uses a free authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator. Takes about 2 minutes.</p>
  </div>;
  if (!methods.recoveryCodes.length) return <div className="two-step-overview two-step-overview-next" role="region" aria-labelledby="two-step-overview-title">
    <p><StatusBadge>Two-step sign-in is on</StatusBadge></p>
    <h3 id="two-step-overview-title">One more step: save recovery codes</h3>
    <p>If you lose your phone or security key, a recovery code gets you back in without waiting for help. Each code works once.</p>
    <div className="context-actions"><a className="button button-primary" href={signInActionHref('create-recovery-codes')}>Create recovery codes</a></div>
  </div>;
  return <div className="two-step-overview two-step-overview-on" role="region" aria-labelledby="two-step-overview-title">
    <p><StatusBadge>Two-step sign-in is on</StatusBadge></p>
    <h3 id="two-step-overview-title">Your account is well protected</h3>
    <p>A stolen password is not enough to get in, and your recovery codes are saved.</p>
  </div>;
}

export function SignInMethodsSection({ methods }: { methods: SignInMethods | null }) {
  return <section className="sign-in-methods" id="sign-in-methods" aria-labelledby="sign-in-methods-heading">
    <h2 id="sign-in-methods-heading">Sign-in methods</h2>
    <p>Each change opens AccessLobby sign-in, which may ask for your password first, then brings you back here.</p>
    {!methods ? <>
      <AvailabilityPanel title="Sign-in methods could not be checked" description="Your current methods are unknown right now, so none are shown. Try again, or change your password below."
        action={<Link className="button button-secondary" href="/security" prefetch={false}>Check again</Link>} />
      <div className="context-actions"><a className="button button-secondary" href={signInActionHref('change-password')}>Change password</a></div>
    </> : <>
      {methods.offered.includes('authenticatorApp') && <TwoStepOverview methods={methods} />}
      <div className="context-grid">
      {methods.offered.includes('authenticatorApp') && <SurfaceCard title="Two-step sign-in">
        <p>{hasSecondStep(methods) ? <StatusBadge>On</StatusBadge> : <StatusBadge tone="neutral">Off</StatusBadge>}</p>
        <p>{methods.authenticatorApp.length || methods.securityKey.length
          ? 'After your password, AccessLobby asks for a code from your authenticator app or for your security key. A passkey sign-in skips this step.'
          : 'After your password, AccessLobby asks for a 6-digit code from an app on your phone, or for your security key.'}</p>
        <CredentialList items={methods.authenticatorApp} fallback="Authenticator app" noun="authenticator apps" />
        <CredentialList items={methods.securityKey} fallback="Security key" noun="security keys" />
        <div className="context-actions">
          <a className="button button-secondary" href={signInActionHref('add-authenticator-app')}>
            {methods.authenticatorApp.length ? 'Add another authenticator app' : 'Add authenticator app'}</a>
          {methods.offered.includes('securityKey') && <a className="button button-secondary" href={signInActionHref('add-security-key')}>
            {methods.securityKey.length ? 'Add another security key' : 'Add security key'}</a>}
        </div>
      </SurfaceCard>}
      {methods.offered.includes('recoveryCodes') && (hasSecondStep(methods) || methods.recoveryCodes.length > 0) && <SurfaceCard title="Recovery codes">
        <p>{methods.recoveryCodes.length ? <StatusBadge tone={(methods.recoveryCodes[0]?.remainingCodes ?? 12) <= 3 ? 'warning' : 'success'}>Saved</StatusBadge>
          : <StatusBadge tone="warning">Not saved</StatusBadge>}</p>
        <p>One-time codes for when you cannot use your phone or security key. Creating new codes replaces the old ones.</p>
        {methods.recoveryCodes.length > 0 && !methods.authenticatorApp.length && !methods.securityKey.length &&
          <p className="context-alert" role="note">Your recovery codes are now your only second step, so AccessLobby asks for one each time you sign in with your password. Remove them if you no longer want two-step sign-in.</p>}
        <CredentialList items={methods.recoveryCodes} fallback="Recovery codes" noun="recovery codes" />
        <div className="context-actions"><a className="button button-secondary" href={signInActionHref('create-recovery-codes')}>
          {methods.recoveryCodes.length ? 'Create new recovery codes' : 'Create recovery codes'}</a></div>
      </SurfaceCard>}
      {methods.offered.includes('passkey') && <SurfaceCard title="Passkeys">
        <p>{methods.passkey.length ? <StatusBadge>{methods.passkey.length === 1 ? '1 passkey' : `${methods.passkey.length} passkeys`}</StatusBadge> : <StatusBadge tone="neutral">None</StatusBadge>}</p>
        <p>Sign in with your fingerprint, face or device PIN instead of typing your password. Your password keeps working.</p>
        <CredentialList items={methods.passkey} fallback="Passkey" noun="passkeys" />
        <div className="context-actions"><a className="button button-secondary" href={signInActionHref('add-passkey')}>Add a passkey</a></div>
      </SurfaceCard>}
      <SurfaceCard title="Password">
        <p>{methods.password.length ? <StatusBadge>Set</StatusBadge> : <StatusBadge tone="neutral">Not set</StatusBadge>}</p>
        <p>{methods.password.length ? 'Everyone can sign in with a password.' : 'You sign in through your company. A password of your own keeps your account open to you if you leave it.'}</p>
        <div className="context-actions"><a className="button button-secondary" href={signInActionHref('change-password')}>{methods.password.length ? 'Change password' : 'Create a password'}</a></div>
      </SurfaceCard>
      </div>
    </>}
    <details className="information-details"><summary>Lost your phone or passkey?</summary>
      <p>Sign in with another method you still have, such as a passkey or a recovery code, then remove the lost one here. A lost passkey is not needed: your password still works.</p>
      <p>If you lost your authenticator app and have no passkey or recovery code, contact the administrator who invited you. An operator must check it is you before resetting your two-step sign-in. Never send passwords, codes or sign-in links.</p>
      <p><Link href="/recovery">Recovery and help</Link></p>
    </details>
  </section>;
}
