import { createHash } from 'node:crypto';

/**
 * EXT-002: the few pages the outside sign-in service shows itself. Everything
 * else a person sees is AccessLobby's own sign-in or permission page.
 *
 * Fixed words only: no page repeats a value from the request, and none names
 * the person. Colours are the sign-in values of design/tokens.json.
 */
const style = 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f7fb;color:#101c35;font:1rem/1.5 system-ui,sans-serif}' +
  'main{box-sizing:border-box;width:min(100%,30rem);padding:2rem 1.5rem}h1{font-size:1.5rem;line-height:1.25}.note{color:#5f6c84;overflow-wrap:anywhere}' +
  '.actions{display:grid;gap:.75rem;margin-top:1.5rem}button{min-height:2.75rem;padding:.7rem 1.25rem;border:1px solid #1558d6;border-radius:.6rem;background:#1558d6;color:#fff;font:inherit;font-weight:600;cursor:pointer}' +
  'button.quiet{background:transparent;color:#1558d6}button:focus-visible{outline:3px solid #1558d6;outline-offset:3px}' +
  '@media(prefers-color-scheme:dark){body{background:#08111f;color:#eef4ff}.note{color:#aab7cd}button{background:#6f9dff;border-color:#6f9dff;color:#061526}button.quiet{color:#6f9dff}button:focus-visible{outline-color:#6f9dff}}';

/** No scripts, no outside content, no framing. `form-action` is left out: after
 * sign-out the browser goes on to the app's own address. */
export const pageHeaders = { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
  'content-security-policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(style).digest('base64')}'; frame-ancestors 'none'; base-uri 'none'` };

const page = (title: string, body: string) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  `<meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><style>${style}</style><title>${title} · AccessLobby</title></head><body><main><p>AccessLobby</p><h1>${title}</h1>${body}</main></body></html>`;

/** `code` is the protocol's own error word, for the app's team. */
export const unfinishedPage = (code?: string) => page('This sign-in did not finish',
  '<p>It may have expired, or the app’s request was not valid. This attempt shared nothing with the app.</p><p>Go back to the app and start signing in again.</p>' +
  (code && /^[a-z_]{1,40}$/.test(code) ? `<p class="note">For the app’s team: ${code}</p>` : ''));
export const unavailablePage = page('Sign-in is unavailable for a moment',
  '<p>Your account is not affected. Wait a minute, then go back to the app and start signing in again.</p>');
export const tooManyPage = page('Too many attempts',
  '<p>Nothing was changed. Wait a minute, then go back to the app and start signing in again.</p>');

/** `form` comes from the library. Its button without a value ends the one app that asked. */
export const signOutPage = (form: string, oneApp: boolean) => page(oneApp ? 'Sign out of this app?' : 'Sign out of your apps?',
  `<p>${oneApp ? 'You can also sign out of' : 'This signs you out of'} every outside app you opened with AccessLobby in this browser.</p><p>You stay signed in to AccessLobby itself.</p>` +
  `${form}<div class="actions">${oneApp ? '<button type="submit" form="op.logoutForm">Sign out of this app</button>' : ''}` +
  `<button type="submit" form="op.logoutForm" name="logout" value="yes"${oneApp ? ' class="quiet"' : ''}>${oneApp ? 'Sign out of all of them' : 'Sign out'}</button></div>`);
export const signedOutPage = (oneApp: boolean) => page(oneApp ? 'You signed out of this app' : 'You signed out of your apps',
  '<p>AccessLobby ended this sign-in. An app may still show your account until it ends its own session. If it does, sign out there too.</p><p>You are still signed in to AccessLobby. On a shared computer, sign out there as well.</p>');
