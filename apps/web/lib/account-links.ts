import { accountLoginReturn, invitationLoginReturn, operatorLoginReturn } from './auth-return';

// Kept apart from account-switch.ts: the error page, which every page loads, uses these links
// and must not bring the sign-out code to the browser.
export const accountsPage = '/accounts';

/** Where the person goes after switching. Only pages this website already returns to, never the list itself. */
export function switchReturn(value: unknown): string | null {
  const page = invitationLoginReturn(value) ?? accountLoginReturn(value) ?? operatorLoginReturn(value);
  return page && page !== accountsPage && !page.startsWith(`${accountsPage}?`) ? page : null;
}
export function accountsHref(returnTo?: unknown): string {
  const page = switchReturn(returnTo);
  return page ? `${accountsPage}?${new URLSearchParams({ returnTo: page })}` : accountsPage;
}
/** Another app names itself, never an address. AccessLobby opens that app's own registered entry. */
export const openApplicationPage = (clientId: string) => `/apps/open/${clientId}`;
