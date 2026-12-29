/** The same kit for the Next.js App Router. Put `handlers` in app/auth/[step]/route.js. */
import { cookies } from 'next/headers';
import { createAccessLobby } from './index.mjs';

export { SignInError, localPath } from './index.mjs';

export function createNextAccessLobby(options) {
  const accessLobby = createAccessLobby(options);
  const notFound = () => new Response('Not found', { status: 404 });
  const step = async context => (await context.params).step;
  return {
    ...accessLobby,
    handlers: {
      async GET(request, context) {
        const name = await step(context);
        return name === 'sign-in' ? accessLobby.signIn(request) : name === 'callback' ? accessLobby.callback(request) : notFound();
      },
      async POST(request, context) { return await step(context) === 'sign-out' ? accessLobby.signOut(request) : notFound(); },
    },
    /** For server components, server actions and route handlers. Call it on every page and action that needs a person. */
    async getSession() { return accessLobby.sessionFrom((await cookies()).get(accessLobby.sessionCookie)?.value); },
    /** For the page at `confirmPath`: who waits to be connected to the account that is signed in the old way. */
    async getPendingConnection(options) {
      const cookie = (await cookies()).getAll().map(({ name, value }) => `${name}=${value}`).join('; ');
      return accessLobby.pendingConnection(new Request(accessLobby.origin, { headers: { cookie } }), options);
    },
  };
}
