import { cookies } from 'next/headers';
import { mergeCookie, parseMergeView, type MergeView } from './account-merge';
import { secureCookie, unseal } from './oidc';

/** Kept for this browser only; anything unreadable or expired is nothing. */
export async function readMergeView(): Promise<MergeView | null> {
  try {
    const value = (await cookies()).get(mergeCookie(secureCookie()))?.value;
    return value ? parseMergeView(await unseal(value)) : null;
  } catch { return null; }
}
