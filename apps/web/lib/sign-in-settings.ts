import { issuer } from './oidc';

/** The sign-in service's own account page, on the public issuer origin. Interim until AccessLobby's own pages replace it. */
export function signInServiceAccountUrl(): string | null {
  try { const url = new URL(`${issuer().replace(/\/+$/, '')}/account/`); return url.protocol === 'https:' || url.hostname === 'localhost' ? url.href : null; }
  catch { return null; }
}
