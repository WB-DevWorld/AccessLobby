import type { AccessLobby, AccessLobbyOptions, Session } from './index.js';
export { SignInError, localPath } from './index.js';
export type { AccessLobbyOptions, Person, Session } from './index.js';
type Context = { params: Promise<{ step: string }> };
export function createNextAccessLobby<Data = unknown>(options: AccessLobbyOptions<Data>): AccessLobby<Data> & {
  handlers: { GET(request: Request, context: Context): Promise<Response>; POST(request: Request, context: Context): Promise<Response> };
  getSession(): Promise<Session<Data>>;
};
