import { cookies } from 'next/headers';
import { TwoStepDialog } from '@/components/two-step-dialog';
import { accountLoginReturn, invitationLoginReturn } from '@/lib/auth-return';
import { shouldPromptTwoStep, twoStepGreeting, twoStepLaterCookie, twoStepPromptCookie } from '@/lib/two-step';

/** Reads two small cookies set at sign-in: no network call on any page. */
export async function TwoStepPrompt({ returnTo }: { returnTo: string }) {
  const jar = await cookies();
  const prompt = jar.get(twoStepPromptCookie())?.value;
  if (!shouldPromptTwoStep(prompt, jar.get(twoStepLaterCookie())?.value)) return null;
  return <TwoStepDialog returnTo={invitationLoginReturn(returnTo) ?? accountLoginReturn(returnTo) ?? '/account'} name={twoStepGreeting(prompt)} />;
}
