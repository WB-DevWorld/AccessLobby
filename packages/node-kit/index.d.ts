export interface Person {
  /** Lasting ID. Store it with `issuer` and `subject`; never match people by email. */
  id: string; issuer: string; subject: string;
  email: string | null; emailVerified: boolean; name: string | null;
}
export type OrganizationState =
  /** `suspended`: show it, but do not act for it. `type` is the owner's own claim unless `typeStatus` is `verified`. */
  | { state: 'chosen'; chooseUrl: string; id: string; name: string; role: 'owner' | 'administrator' | 'member'; status: 'active' | 'suspended';
      type: string | null; typeStatus: 'self_described' | 'pending' | 'verified' | 'rejected' }
  /** `none` is an answer: do not keep asking. For `not_chosen` and `ended`, offer `chooseUrl`. */
  | { state: 'not_chosen' | 'none' | 'ended'; chooseUrl: string }
  /** It could not be read at sign-in. Signing in again asks again. */
  | { state: 'unavailable' };
export type Session<Data = unknown> =
  | { state: 'active'; person: Person; data: Data | null; expiresAt: Date;
      /** When the person last entered a password or used a passkey, maybe for another app. `null` if AccessLobby did not say. */
      signedInAt: Date | null;
      /** Only with the `organization` option. As it was at sign-in. */
      organization?: OrganizationState }
  | { state: 'signed-out' }
  /** The check could not be made. Say "try again", never "no access". */
  | { state: 'unavailable' };
export type SignInErrorKind = 'denied' | 'suspended' | 'signup_closed' | 'ended' | 'expired' | 'cancelled' | 'not_fresh' | 'already_connected' | 'busy' | 'unavailable' | 'signed_in_elsewhere' | 'setup';
export class SignInError extends Error {
  readonly kind: SignInErrorKind; readonly code: string; readonly status: number; readonly title: string; readonly detail: string; readonly requestId?: string;
  /** Your `save` and `onSignIn` may throw one, for example `new SignInError('already_connected', 'user_has_another_link')`. */
  constructor(kind: SignInErrorKind, code: string, requestId?: string);
}
export interface SignInDetails {
  /** When the person last entered a password or used a passkey. */
  signedInAt: Date | null;
  /** This sign-in was asked for with `?fresh=1`, and the time was checked. */
  fresh: boolean;
}
export interface ConnectionAccount {
  /** Names the current sign-in in your app: its session ID and user ID together. Never only the user ID, and never something the page sent. The same at every step. */
  account: string;
}
export interface PendingConnection { person: Person; expiresAt: Date }
export interface AccessLobbyOptions<Data = unknown> {
  issuer: string; api: string; clientId: string;
  /** Your app's own address, for example https://app.example.com */
  origin: string;
  /** At least 32 random characters. Changing it signs everyone out. */
  cookieSecret: string;
  /** PKCS #8 PEM ("BEGIN PRIVATE KEY") of the key registered in developer tools. */
  privateKey?: string;
  /** Default /auth/callback. Must be the registered callback address. */
  callbackPath?: string;
  /** Default `origin/`. Must be the registered sign-out return address. */
  logoutUri?: string;
  signedOutPath?: string;
  /** Starts the name of both cookies. Default `al`. Give each app its own when several share one host name. */
  cookieName?: string;
  /** Default `/`. For example `/shop`: the browser then sends the cookies only to pages of this app. `callbackPath` must be inside it. */
  cookiePath?: string;
  /** Read the one organization the person chose to share with this app. Needs `website`. */
  organization?: boolean;
  /** The AccessLobby website, where people choose. */
  website?: string;
  /** Find or create your own user here. A small result comes back as `session.data`. */
  onSignIn?(person: Person, organization: OrganizationState | undefined, details: SignInDetails): Data | null | undefined | Promise<Data | null | undefined>;
  /** Every value except `cause` is safe to log. */
  onError?(error: { kind: SignInErrorKind; code: string; requestId?: string; cause?: unknown }): void;
  errorPage?(error: SignInError, request: Request): Response | Promise<Response>;
  fetch?: typeof fetch; now?: () => number;
}
export interface AccessLobby<Data = unknown> {
  readonly sessionCookie: string;
  readonly origin: string;
  signIn(request: Request, options?: { /** Fills in the address on AccessLobby's page. Not proof of anything: read `person.email` and `emailVerified` afterwards. */ email?: string | null }): Promise<Response>;
  callback(request: Request): Promise<Response>;
  session(request: Request): Promise<Session<Data>>;
  sessionFrom(cookie: string | undefined): Promise<Session<Data>>;
  signOut(request: Request): Promise<Response>;
  /** Starts connecting the account of someone who is signed in to your app the old way. They sign in to AccessLobby afresh and come back to `confirmPath`. */
  connect(request: Request, options: ConnectionAccount & { confirmPath: string }): Promise<Response>;
  /** For the page at `confirmPath`: show this person beside your own account, and ask. `null` when nothing waits for this account. */
  pendingConnection(request: Request, options: ConnectionAccount): Promise<PendingConnection | null>;
  /** For the POST from that page. `save` stores the link in one transaction and throws `already_connected` when either side has another link. */
  finishConnection(request: Request, options: ConnectionAccount & { save(person: Person): Data | null | undefined | Promise<Data | null | undefined>; returnTo?: string }): Promise<Response>;
}
export function createAccessLobby<Data = unknown>(options: AccessLobbyOptions<Data>): AccessLobby<Data>;
/** The path itself when it stays on this app, otherwise "/". */
export function localPath(value: unknown): string;
