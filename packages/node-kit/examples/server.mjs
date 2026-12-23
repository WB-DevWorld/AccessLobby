/** A whole app with AccessLobby sign-in, on Node's own HTTP server. */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createAccessLobby } from '@accesslobby/node-kit';

const { ACCESSLOBBY_ISSUER, ACCESSLOBBY_API, ACCESSLOBBY_CLIENT_ID, ACCESSLOBBY_PRIVATE_KEY_FILE, APP_ORIGIN, COOKIE_SECRET, PORT = '3000' } = process.env;
const accessLobby = createAccessLobby({
  issuer: ACCESSLOBBY_ISSUER, api: ACCESSLOBBY_API, clientId: ACCESSLOBBY_CLIENT_ID, origin: APP_ORIGIN, cookieSecret: COOKIE_SECRET,
  privateKey: ACCESSLOBBY_PRIVATE_KEY_FILE && readFileSync(ACCESSLOBBY_PRIVATE_KEY_FILE, 'utf8'),
  onError: ({ kind, code, requestId }) => console.warn(JSON.stringify({ event: 'sign_in', kind, code, requestId })),
});
const html = (body, status = 200) => new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Example</title><main>${body}</main></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

async function app(request) {
  const { pathname } = new URL(request.url);
  if (request.method === 'GET' && pathname === '/auth/sign-in') return accessLobby.signIn(request);
  if (request.method === 'GET' && pathname === '/auth/callback') return accessLobby.callback(request);
  if (pathname === '/auth/sign-out') return accessLobby.signOut(request);
  if (pathname !== '/') return html('<h1>Not found</h1>', 404);
  const session = await accessLobby.session(request);
  if (session.state === 'unavailable') return html('<h1>Please try again soon</h1><p>We could not check your sign-in.</p>', 503);
  if (session.state === 'signed-out') return html('<h1>Welcome</h1><p><a href="/auth/sign-in">Sign in with AccessLobby</a></p>');
  // Your own rules decide what this person may do. Signing in gives them no role.
  return html(`<h1>Signed in</h1><p>Your ID here: <code>${session.person.id}</code></p>
    <form method="post" action="/auth/sign-out"><button>Sign out of this app</button> <button name="everywhere" value="1">Sign out of AccessLobby too</button></form>`);
}

createServer(async (incoming, outgoing) => {
  const chunks = []; let size = 0;
  for await (const chunk of incoming) if ((size += chunk.length) <= 65_536) chunks.push(chunk);
  const hasBody = !['GET', 'HEAD'].includes(incoming.method);
  const response = await app(new Request(APP_ORIGIN + incoming.url, { method: incoming.method, headers: Object.entries(incoming.headers).map(([name, value]) => [name, String(value)]),
    ...(hasBody ? { body: Buffer.concat(chunks) } : {}) })).catch(() => html('<h1>Something went wrong</h1>', 500));
  outgoing.writeHead(response.status, [...response.headers].flat());
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}).listen(Number(PORT));
