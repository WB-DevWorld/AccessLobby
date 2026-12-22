import Link from 'next/link';
import type { ReactNode } from 'react';
import { OperatorVerificationAction } from '@/components/operator-verification-action';
import { ThemeToggle } from '@/components/theme-toggle';
import { BrandMark, SkipLink } from '@/components/ui';
import { operatorVerificationHref } from '@/lib/auth-return';
import { getCurrentAccessToken } from '@/lib/current-identity';
import { operatorSetupHref } from '@/lib/sign-in-actions';
import { operatorVerificationMethods, readSignInMethods, type SignInMethods } from '@/lib/sign-in-methods';

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return <div className="state-page"><SkipLink />
    <header className="state-page-header"><BrandMark /><ThemeToggle /></header>
    <main className="state-panel" id="main-content">
      <p className="eyebrow">AccessLobby operator console</p>
      <h1>{title}</h1>
      {children}
    </main>
  </div>;
}

/** Ask for a second step the person already has, or let them choose their first. Presentation only: the API decides access. */
export function OperatorStepUpPanel({ methods, returnTo }: { methods: SignInMethods | null; returnTo?: string }) {
  const own = methods && operatorVerificationMethods(methods);
  if (!methods || own) return <Frame title="Verify operator access">
    <p>{own ? `Confirm it is you with ${own}. You can keep several, and use any of them.`
      : 'Additional sign-in verification is required for the operator console.'}</p>
    <div className="state-actions">
      <OperatorVerificationAction />
      <Link className="button button-secondary" href="/account">Your account</Link>
    </div>
    {own && <p className="operator-step-up-note"><Link className="text-link" href="/security#sign-in-methods">Add or change your sign-in methods</Link></p>}
  </Frame>;
  const choices = [
    { kind: 'authenticatorApp', title: 'Authenticator app', detail: 'A six-digit code from a free app on your phone.', href: operatorVerificationHref(returnTo) },
    { kind: 'securityKey', title: 'Security key', detail: 'A small USB or NFC key that you touch.', href: operatorSetupHref('add-security-key', returnTo) },
    { kind: 'passkey', title: 'Passkey', detail: 'Your fingerprint, face or screen lock on this device.', href: operatorSetupHref('add-passkey', returnTo) },
  ].filter(choice => methods.offered.includes(choice.kind as keyof Omit<SignInMethods, 'offered'>));
  return <Frame title="Set up a second sign-in step">
    <p id="operator-setup-description">The operator console needs more than a password. Choose how you want to confirm it is you.</p>
    <ul className="operator-setup-choices" aria-describedby="operator-setup-description">
      {/* Document navigation: an OIDC start is never prefetched by the client router. */}
      {choices.map(choice => <li key={choice.kind}><a href={choice.href}><strong>{choice.title}</strong><span>{choice.detail}</span></a></li>)}
    </ul>
    <p className="operator-step-up-note">You can add more later, with recovery codes in case you lose one, on Security.</p>
    <div className="state-actions"><Link className="button button-secondary" href="/account">Your account</Link></div>
  </Frame>;
}

export async function OperatorStepUp({ returnTo }: { returnTo?: string }) {
  // Unknown methods show the plain request: the sign-in service still asks for the right step.
  const token = await getCurrentAccessToken().catch(() => null);
  return <OperatorStepUpPanel methods={token ? await readSignInMethods(token) : null} returnTo={returnTo} />;
}
