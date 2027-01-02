import { boundedForm } from './admin-action';
import { adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';

/** OWN-005: an organization's app moves to another organization or to a person. */
export const applicationMovesContract = 'accesslobby.application-moves.v0.1';

export type MoveDecision = 'agree' | 'accept' | 'decline' | 'cancel';
export type MoveStatus = 'agreeing' | 'waiting' | 'completed' | 'cancelled' | 'declined' | 'expired' | 'stopped';
export type ApplicationMove = {
  id: string; application: { id: string; name: string; clientId: string }; from: { organizationId: string; name: string };
  to: { kind: 'organization'; organizationId: string; name: string } | { kind: 'person'; personId: string; name: string | null };
  requestedBy: string; requestedByName: string | null; secondOwner: { agreedBy: string | null } | null; acceptedBy: string | null;
  status: MoveStatus; createdAt: string; expiresAt: string; completesAt: string | null; closedAt: string | null; youCan: MoveDecision[];
};
export type WhyNot = 'personal_app' | 'outside_app' | 'owners_only' | 'application_cancelled' | 'switched_off';
export type ApplicationMoveState = {
  applicationId: string; ownedByOrganization: boolean; move: ApplicationMove | null; lastMove: ApplicationMove | null; canStart: boolean;
  whyNot: WhyNot | null; recentSignIn: boolean; waitingDays: number; agreementDays: number;
  choices: { organizations: { id: string; name: string }[]; people: { personId: string; name: string | null }[] };
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 120): value is string => typeof value === 'string' && value.length >= 1 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const name = (value: unknown): value is string | null => value === null || text(value, 200);
const instant = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const maybeInstant = (value: unknown): value is string | null => value === null || instant(value);
const statuses: MoveStatus[] = ['agreeing', 'waiting', 'completed', 'cancelled', 'declined', 'expired', 'stopped'];
const decisions: MoveDecision[] = ['agree', 'accept', 'decline', 'cancel'];
const whyNots: WhyNot[] = ['personal_app', 'outside_app', 'owners_only', 'application_cancelled', 'switched_off'];
const id = (value: unknown): value is string => adminUuid(value);
const lower = (value: string) => value.toLowerCase();

export function parseApplicationMove(value: unknown): ApplicationMove | null {
  if (!record(value) || !id(value.id) || !record(value.application) || !record(value.from) || !record(value.to) || !Array.isArray(value.youCan)) return null;
  const { application: app, from, to } = value;
  if (!id(app.id) || !text(app.name) || typeof app.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(app.clientId)) return null;
  if (!id(from.organizationId) || !text(from.name)) return null;
  let target: ApplicationMove['to'];
  if (to.kind === 'organization' && id(to.organizationId) && text(to.name)) target = { kind: 'organization', organizationId: lower(to.organizationId), name: to.name };
  else if (to.kind === 'person' && id(to.personId) && name(to.name)) target = { kind: 'person', personId: lower(to.personId), name: to.name };
  else return null;
  const second = value.secondOwner;
  if (!(second === null || (record(second) && (second.agreedBy === null || id(second.agreedBy))))) return null;
  if (!id(value.requestedBy) || !name(value.requestedByName) || !(value.acceptedBy === null || id(value.acceptedBy))) return null;
  if (!statuses.includes(value.status as MoveStatus) || !instant(value.createdAt) || !instant(value.expiresAt) ||
      !maybeInstant(value.completesAt) || !maybeInstant(value.closedAt)) return null;
  if (!value.youCan.every(item => decisions.includes(item as MoveDecision))) return null;
  return { id: lower(value.id), application: { id: lower(app.id), name: app.name, clientId: app.clientId }, from: { organizationId: lower(from.organizationId), name: from.name },
    to: target, requestedBy: lower(value.requestedBy), requestedByName: value.requestedByName,
    secondOwner: second === null ? null : { agreedBy: (second as { agreedBy: string | null }).agreedBy?.toLowerCase() ?? null },
    acceptedBy: (value.acceptedBy as string | null)?.toLowerCase() ?? null, status: value.status as MoveStatus, createdAt: value.createdAt,
    expiresAt: value.expiresAt, completesAt: value.completesAt, closedAt: value.closedAt, youCan: value.youCan as MoveDecision[] };
}

export function parseApplicationMoveState(value: unknown, appId: string): ApplicationMoveState | null {
  if (!record(value) || value.contract !== applicationMovesContract || !id(value.applicationId) || lower(value.applicationId) !== lower(appId) ||
      !record(value.owner) || !record(value.choices) || !record(value.policy) || typeof value.canStart !== 'boolean' || typeof value.recentSignIn !== 'boolean') return null;
  if (!(value.whyNot === null || whyNots.includes(value.whyNot as WhyNot))) return null;
  const move = value.move === null ? null : parseApplicationMove(value.move);
  const lastMove = value.lastMove === null ? null : parseApplicationMove(value.lastMove);
  if ((value.move !== null && !move) || (value.lastMove !== null && !lastMove)) return null;
  const { organizations, people } = value.choices;
  if (!Array.isArray(organizations) || !Array.isArray(people) || organizations.length > 100 || people.length > 100) return null;
  const orgs: { id: string; name: string }[] = [], persons: { personId: string; name: string | null }[] = [];
  for (const item of organizations) { if (!record(item) || !id(item.id) || !text(item.name)) return null; orgs.push({ id: lower(item.id), name: item.name }); }
  for (const item of people) { if (!record(item) || !id(item.personId) || !name(item.name)) return null; persons.push({ personId: lower(item.personId), name: item.name }); }
  const { waitingDays, agreementDays } = value.policy;
  if (!Number.isSafeInteger(waitingDays) || !Number.isSafeInteger(agreementDays)) return null;
  return { applicationId: lower(value.applicationId), ownedByOrganization: value.owner.kind === 'organization', move, lastMove, canStart: value.canStart,
    whyNot: value.whyNot as WhyNot | null, recentSignIn: value.recentSignIn, waitingDays: waitingDays as number, agreementDays: agreementDays as number,
    choices: { organizations: orgs, people: persons } };
}

export type OrganizationMoves = { recentSignIn: boolean; leaving: ApplicationMove[]; arriving: ApplicationMove[] };
export function parseOrganizationMoves(value: unknown, organizationId: string): OrganizationMoves | null {
  if (!record(value) || value.contract !== applicationMovesContract || !id(value.organizationId) || lower(value.organizationId) !== lower(organizationId) ||
      typeof value.recentSignIn !== 'boolean' || !Array.isArray(value.leaving) || !Array.isArray(value.arriving) || value.leaving.length + value.arriving.length > 50) return null;
  const org = lower(organizationId);
  const leaving = value.leaving.map(parseApplicationMove), arriving = value.arriving.map(parseApplicationMove);
  if (!leaving.every(m => m?.from.organizationId === org) || !arriving.every(m => m?.to.kind === 'organization' && m.to.organizationId === org)) return null;
  return { recentSignIn: value.recentSignIn, leaving: leaving as ApplicationMove[], arriving: arriving as ApplicationMove[] };
}

export type PersonMoves = { recentSignIn: boolean; moves: ApplicationMove[] };
export function parsePersonMoves(value: unknown): PersonMoves | null {
  if (!record(value) || value.contract !== applicationMovesContract || typeof value.recentSignIn !== 'boolean' || !Array.isArray(value.moves) || value.moves.length > 100) return null;
  const moves = value.moves.map(parseApplicationMove);
  if (!moves.every(m => m?.to.kind === 'person')) return null;
  return { recentSignIn: value.recentSignIn, moves: moves as ApplicationMove[] };
}

/** Who the app goes to, in words. */
export const moveTarget = (move: ApplicationMove) => move.to.kind === 'organization' ? move.to.name : move.to.name ?? 'a member of the company';

export const applicationMoveNotices: Record<string, { text: string; role: 'status' | 'alert' }> = {
  started: { text: 'Move started. Nothing changes until everyone has agreed and the waiting time has passed.', role: 'status' },
  agreed: { text: 'You agreed to the move.', role: 'status' },
  accepted: { text: 'You accepted. The move finishes after the waiting time unless an owner of the old company cancels it.', role: 'status' },
  declined: { text: 'You declined. The app stays where it is.', role: 'status' },
  cancelled: { text: 'Move cancelled. The app stays with the company.', role: 'status' },
  recent_sign_in_required: { text: 'Sign in again first, then try once more. Nothing was changed.', role: 'alert' },
  owners_only: { text: 'Only an owner of the company can move its app.', role: 'alert' },
  outside_app_cannot_move: { text: 'An app from an outside company can’t move. Its sharing records name this company.', role: 'alert' },
  application_move_open: { text: 'A move of this app is already open. Cancel it first to start another.', role: 'alert' },
  organization_not_found: { text: 'You can only move an app to a company you belong to.', role: 'alert' },
  person_not_found: { text: 'That person is no longer a member of the company.', role: 'alert' },
  same_owner: { text: 'The app already belongs to that company.', role: 'alert' },
  too_many_open_moves: { text: 'That company already has 25 moves waiting for it. Ask its owners to decide on those first.', role: 'alert' },
  managers_required: { text: 'Your company has too few owners and administrators, and the time to name more has passed. Name them on its People page, then try again.', role: 'alert' },
  application_moves_off: { text: 'Moving apps is not switched on here yet. You can still cancel or decline a move. Nothing was changed.', role: 'alert' },
  organization_inactive: { text: 'One of the two companies is suspended or waiting for a second owner, so the move can’t go on. Nothing was changed.', role: 'alert' },
  application_move_closed: { text: 'This move is no longer open. It may have finished, expired or been cancelled.', role: 'alert' },
  application_move_not_found: { text: 'This move is no longer available.', role: 'alert' },
  move_decision_not_yours: { text: 'That step is for someone else.', role: 'alert' },
  application_not_organization_owned: { text: 'This app belongs to a person. To give it to a company, use “Hand this app to”.', role: 'alert' },
  application_move_unavailable: { text: 'A cancelled request can’t be moved.', role: 'alert' },
  unavailable: { text: 'The result could not be confirmed. Reload the page to see the move before trying again.', role: 'alert' },
};

const headers = { 'cache-control': 'private, no-store, max-age=0' };
const error = (body: string, status: number) => new Response(body, { status, headers });
const redirect = (path: string, expectedOrigin: string) => new Response(null, { status: 303, headers: { ...headers, location: new URL(path, expectedOrigin).href } });
type Api = (path: string, init: { method: string; body?: object }) => Promise<Response>;
type Dependencies = { hasSession: () => Promise<boolean>; api: Api };

function exactFields(form: URLSearchParams, required: string[]) {
  return required.every(key => form.getAll(key).length === 1) && Array.from(form.keys()).every(key => required.includes(key));
}

async function forward(api: Api, path: string, body: object, success: (move: ApplicationMove) => string | null) {
  try {
    const response = await api(path, { method: 'POST', body });
    if (response.status === 401) return { status: 401 as const };
    const result: unknown = await response.json().catch(() => null);
    if (response.ok && record(result) && result.contract === applicationMovesContract) {
      const move = parseApplicationMove(result.move);
      return { notice: (move && success(move)) ?? 'unavailable' };
    }
    const code = record(result) && typeof result.error === 'string' ? result.error : '';
    if (!response.ok && Object.hasOwn(applicationMoveNotices, code)) return { notice: code };
  } catch { /* A lost response does not say whether the change committed. */ }
  return { notice: 'unavailable' };
}

async function begin(request: Request, expectedOrigin: string, page: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  return null;
}

/** /apps/manage/[id]/move/action: an owner starts a move. `to` is "organization:<id>" or "person:<id>". */
export async function handleStartMove(request: Request, expectedOrigin: string, appId: string, dependencies: Dependencies) {
  if (!adminUuid(appId)) return error('Application unavailable', 404);
  const app = appId.toLowerCase(), page = `/apps/manage/${app}`;
  const stopped = await begin(request, expectedOrigin, page, dependencies);
  if (stopped) return stopped;
  const form = await boundedForm(request);
  const to = /^(organization|person):([0-9a-fA-F-]{36})$/.exec(form?.get('to') ?? '');
  if (!form || !exactFields(form, ['to']) || !to || !adminUuid(to[2])) return error('Invalid move', 400);
  const target = to[2]!.toLowerCase(), body = to[1] === 'organization' ? { organizationId: target } : { personId: target };
  const result = await forward(dependencies.api, `/v1/applications/${app}/move`, body, move =>
    move.application.id === app && move.status === 'agreeing' && (move.to.kind === 'organization' ? move.to.organizationId : move.to.personId) === target ? 'started' : null);
  if ('status' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${page}?move=${encodeURIComponent(result.notice)}#move`, expectedOrigin);
}

const returnPages = [/^\/apps\/manage\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, /^\/organizations\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, /^\/apps\/manage$/];
const decided: Record<MoveDecision, string> = { agree: 'agreed', accept: 'accepted', decline: 'declined', cancel: 'cancelled' };

/** /apps/moves/action: agree, accept, decline or cancel, then back to the page the person came from. */
export async function handleMoveDecision(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return error('Origin rejected', 403);
  const form = await boundedForm(request);
  const back = form?.get('returnTo') ?? '';
  const decision = form?.get('decision') as MoveDecision, moveId = form?.get('moveId');
  if (!form || !exactFields(form, ['decision', 'moveId', 'returnTo']) || !decisions.includes(decision) || !adminUuid(moveId) ||
      !returnPages.some(pattern => pattern.test(back))) return error('Invalid move decision', 400);
  const page = back;
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return error('Account access unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(page, expectedOrigin);
  const result = await forward(dependencies.api, `/v1/application-moves/${moveId.toLowerCase()}/decision`, { decision }, move => {
    if (move.id !== moveId.toLowerCase()) return null;
    const recorded = decision === 'cancel' ? move.status === 'cancelled' : decision === 'decline' ? move.status === 'declined'
      : ['agreeing', 'waiting'].includes(move.status) && (decision === 'accept' ? move.acceptedBy !== null : move.secondOwner?.agreedBy != null);
    return recorded ? decided[decision] : null;
  });
  if ('status' in result) return actionNotSavedRedirect(page, expectedOrigin);
  return redirect(`${page}?move=${encodeURIComponent(result.notice)}#move`, expectedOrigin);
}
