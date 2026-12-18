import { cookies } from 'next/headers';
import { TwoStepDialog } from '@/components/two-step-dialog';
import { accountLoginReturn } from '@/lib/auth-return';
import { shouldPromptTwoStep, twoStepLaterCookie, twoStepPromptCookie } from '@/lib/two-step';

/** Reads two small cookies set at sign-in: no network call on any page. */
export async function TwoStepPrompt({ returnTo }: { returnTo: string }) {
  const jar = await cookies();
  if (!shouldPromptTwoStep(jar.get(twoStepPromptCookie())?.value, jar.get(twoStepLaterCookie())?.value)) return null;
  return <TwoStepDialog returnTo={accountLoginReturn(returnTo) ?? '/account'} />;
}
