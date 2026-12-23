import { cookies } from 'next/headers';
import { parseRecoveryView, recoveryCookie, type RecoveryView } from './account-recovery';
import { secureCookie, unseal } from './oidc';

/** The new key or request answer kept for this browser only; anything unreadable or expired is nothing. */
export async function readRecoveryView(): Promise<RecoveryView | null> {
  try {
    const value = (await cookies()).get(recoveryCookie(secureCookie()))?.value;
    return value ? parseRecoveryView(await unseal(value)) : null;
  } catch { return null; }
}
