import { loginHref } from './auth-return';

/** A failed download opens as a readable page instead of raw JSON. The copy is
 * fixed per code; nothing from the request or upstream reply is reflected. */
const messages: Record<string, { title: string; description: string }> = {
  unauthorized: { title: 'Sign in to download', description: 'Your session ended, so the file was not created. Sign in again, then start the download again.' },
  account_access_denied: { title: 'This download is not available to you', description: 'Your account cannot download this file.' },
  operator_access_denied: { title: 'Operator access required', description: 'This account cannot download operator history.' },
  application_not_found: { title: 'App not found', description: 'This app is unavailable to you.' },
  application_grants_unavailable: { title: 'Entry grants are not available', description: 'There is a list to download only while the app is on and its entry rule lets people in one by one.' },
  invalid_grant_export_query: { title: 'Use the download link on the page', description: 'This download link is not valid. Return to the page and use its download link.' },
  invalid_audit_query: { title: 'Check the history filters', description: 'The filters for this download are not valid. Return to operator history and check them.' },
  invalid_account_export_query: { title: 'Use the download link on the page', description: 'This download link is not valid. Return to your identity page and use “Download my data”.' },
  account_export_busy: { title: 'Please wait a moment', description: 'You have downloaded your data several times in a short time. No file was created. Try again in a minute.' },
  organization_not_found: { title: 'This report is not available to you', description: 'Only the organization’s owners and administrators can download who has access.' },
  invalid_access_report_query: { title: 'Use the download link on the page', description: 'This download link is not valid. Return to the access report and use its download link.' },
  method_not_allowed: { title: 'Use the download link on the page', description: 'This address only supports opening the download link.' },
};
const unavailable = { title: 'The download could not be created', description: 'No file was created. Try again in a moment.' };

const escape = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

export function exportFailurePage(status: number, code: string, back: { href: string; label: string; returnTo: string }, headers: Record<string, string>): Response {
  const message = Object.hasOwn(messages, code) ? messages[code]! : unavailable;
  const signIn = code === 'unauthorized' ? `<a href="${escape(loginHref(back.returnTo))}">Sign in</a> ` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${escape(message.title)} | AccessLobby</title></head><body><main>` +
    `<h1>${escape(message.title)}</h1><p>${escape(message.description)}</p><p>${signIn}<a href="${escape(back.href)}">${escape(back.label)}</a></p>` +
    `</main></body></html>`;
  // Keep the download's private/no-store and nosniff headers. This document has
  // no script or style, so its own policy allows neither.
  return new Response(html, { status, headers: { ...headers, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'x-accesslobby-export-error': code } });
}
