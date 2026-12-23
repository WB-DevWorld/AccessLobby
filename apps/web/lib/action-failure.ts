/** A form that is refused before anything is sent, or refused by the API, opens as
 * a readable page instead of a bare line of text (EA-016). The callers use it only
 * when nothing was changed; an unknown outcome redirects with its own notice.
 * The copy is fixed. Nothing from the request or the API reply is reflected. */
type Message = { title: string; description: string };

const unavailable: Message = { title: 'We could not save that',
  description: 'AccessLobby could not check your account just now, so nothing was changed. Wait a moment, go back and send the form again.' };
const byStatus: Record<number, Message> = {
  400: { title: 'That form could not be used', description: 'Something in the form was missing or not valid, so nothing was changed. Go back, reload the page and try again.' },
  403: { title: 'You cannot make this change', description: 'Your account does not have the access this change needs right now, so nothing was changed. Your access may have changed since you opened the page.' },
  404: { title: 'That item is not available', description: 'It may have been removed, or your account cannot see it. Nothing was changed.' },
  405: { title: 'Use the form on the page', description: 'This address only accepts a form sent from its page. Nothing was changed.' },
};
const otherSite: Message = { title: 'That form did not come from AccessLobby',
  description: 'For your safety it was refused and nothing was changed. Open the page on AccessLobby and send the form there.' };

// The stylesheet is a public file: the site's policy (proxy.ts) and this one both allow it, and neither allows inline styles.
const policy = "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** A small document for answers given outside the app's own pages. `body` is fixed copy, never request data. */
function plainPage(title: string, body: string, status: number, headers: Record<string, string>): Response {
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<meta name="robots" content="noindex"><meta name="color-scheme" content="light dark"><title>${title} | AccessLobby</title>` +
    `<link rel="stylesheet" href="/plain-page.css"></head><body><main><p>AccessLobby</p><h1>${title}</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers: { ...headers, 'content-type': 'text/html; charset=utf-8',
    'x-content-type-options': 'nosniff', 'content-security-policy': policy } });
}

export function actionFailurePage(reason: string, status: number, headers: Record<string, string>): Response {
  const message = reason === 'Origin rejected' ? otherSite : byStatus[status] ?? unavailable;
  return plainPage(message.title, `<p>${message.description}</p><p>Your browser’s Back button returns to the form.</p>` +
    '<p><a href="/account">Go to your account</a> <a href="/help">Get help</a></p>', status, { ...headers, 'x-accesslobby-action-error': reason });
}

/** Shows a new key once, to a browser that sent the form without the page's script. The caller has checked both values' shape. */
export function oneTimeKeyPage(key: string, backPath: string, headers: Record<string, string>): Response {
  return plainPage('Copy your new key now', `<p><code>${key}</code></p><p>This is the only time it is shown. Paste it into your staff directory, then keep it nowhere else.</p>` +
    `<p><a href="${backPath}">Back to staff import</a></p>`, 200, headers);
}

/** A signed-in page whose session could not be checked. It is not a sign-out: trying again may simply work. */
export function sessionUnavailablePage(headers: Record<string, string>): Response {
  return plainPage('We could not check your sign-in', '<p>This is a problem on our side. You have not been signed out. Wait a moment, then try again.</p>' +
    '<p><a href="">Try again</a> <a href="/">Go to the home page</a></p>', 503, headers);
}
