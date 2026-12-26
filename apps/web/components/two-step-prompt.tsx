import { cookies } from 'next/headers';
import { TwoStepDialog } from '@/components/two-step-dialog';
import { getCurrentIdentity } from '@/lib/current-identity';
import { accountLoginReturn, invitationLoginReturn } from '@/lib/auth-return';
import { shouldPromptTwoStep, twoStepGreeting, twoStepLaterCookie, twoStepPromptCookie } from '@/lib/two-step';

/** Reads two small cookies set at sign-in, then the identity this page already read. A new
 * account is asked from its second day, not before the person has seen anything (REG-002). */
export async function TwoStepPrompt({ returnTo }: { returnTo: string }) {
  const jar = await cookies();
  const prompt = jar.get(twoStepPromptCookie())?.value;
  if (!shouldPromptTwoStep(prompt, jar.get(twoStepLaterCookie())?.value)) return null;
  const identity = await getCurrentIdentity();
  if (identity.state === 'ready' && identity.person.newAccount) return null;
  return <TwoStepDialog returnTo={invitationLoginReturn(returnTo) ?? accountLoginReturn(returnTo) ?? '/account'} name={twoStepGreeting(prompt)} />;
}
