import type { AuthenticatedSubject, VerifyToken } from './auth.js';
import { isCurrentDevice, isCurrentPersonAuthentication, type Identity } from './identity.js';
import type { AnonymousBudgetClass, RequestBudgetDecision, RequestBudgets, VerifiedBudgetSubject } from './request-budget.js';

/**
 * HTTP-facing order of request budget charges around credential verification.
 *
 * The anonymous socket-keyed bucket is charged only when a presented bearer or
 * peer-session capability FAILS verification. A verified request is charged
 * only to its verified durable person and client. Behind a reverse proxy or the
 * web BFF every caller shares one socket address, so a socket bucket charged
 * before verification let any unauthenticated flood deny sign-in to everyone.
 *
 * There is deliberately no socket-keyed pre-verification ceiling: it would be
 * shared by all proxied callers and would reintroduce the same denial at a
 * higher rate. A failed bearer costs JWS parsing and at most one RS256 public
 * key verification (an unknown key ID refreshes the JWKS at most once per JOSE
 * cooldown); a failed capability costs one indexed lookup bounded by the
 * database pool. Volumetric floods belong to a qualified edge limit.
 */
export type BudgetDenial = Extract<RequestBudgetDecision, { allowed: false }>;

/** Status and fixed error code only: never a key, identity or bucket detail. */
export type Rejection = Readonly<{ status: number; error: string; retryAfterSeconds?: number }>;

export function budgetRejection(decision: BudgetDenial): Rejection {
  return Object.freeze({ status: decision.status, error: decision.error, retryAfterSeconds: decision.retryAfterSeconds });
}

/** Write a rejection as no-store JSON; a budget denial carries Retry-After. */
/** The part of an Express response that a rejection writes. */
export interface RejectionResponse {
  setHeader(name: string, value: string): unknown;
  status(code: number): { json(body: unknown): unknown };
}

export function sendRejection(res: RejectionResponse, rejection: Rejection, requestId?: string): void {
  res.setHeader('cache-control', 'no-store');
  if (rejection.retryAfterSeconds !== undefined) res.setHeader('retry-after', String(rejection.retryAfterSeconds));
  res.status(rejection.status).json({ error: rejection.error, ...(requestId ? { requestId } : {}) });
}

/**
 * A presented credential failed. Charge the server socket's failure bucket; once
 * it is exhausted the failure is reported as 429 instead of its own status. This
 * never admits anything: both outcomes are refusals.
 */
export function failedCredential(budgets: RequestBudgets, name: AnonymousBudgetClass,
  serverRemoteAddress: string | undefined, status: number, error: string): Rejection {
  const decision = budgets.decideAnonymous(name, serverRemoteAddress);
  return decision.allowed ? Object.freeze({ status, error }) : budgetRejection(decision);
}

export interface BearerAuthenticationDependencies {
  readonly budgets: RequestBudgets;
  readonly verifyToken: VerifyToken;
  /** A server-side dependency failure: neither the caller's fault nor charged. */
  readonly isUnavailable: (error: unknown) => boolean;
  readonly resolve: (actor: AuthenticatedSubject) => Promise<Identity>;
  readonly isRevoked?: (issuer: string, sid: string, authTime?: number) => Promise<boolean>;
  readonly onRejected?: (error: unknown) => void;
}
export interface BearerAuthenticationRequest {
  readonly authorization: string | undefined;
  /** The server-established socket address only; never a forwarding header. */
  readonly serverRemoteAddress: string | undefined;
  readonly firstParty?: boolean;
  /** Every client must carry a session ID; otherwise only the first-party web. */
  readonly requireSession?: boolean;
  readonly unavailableError?: string;
  /** Charge the verified subject before protected work (private class, or the verified anonymous table). */
  readonly charge: (subject: VerifiedBudgetSubject) => RequestBudgetDecision;
}
export type BearerAuthenticationResult =
  | Readonly<{ ok: true; actor: AuthenticatedSubject; person: Identity }>
  | Readonly<{ ok: false; rejection: Rejection }>;

/**
 * Verify a bearer and current person, then charge the verified subject. Every
 * refusal before the verified charge (signature/claims, wrong client, missing
 * or ended session, suspended person) is a failed credential charged to the
 * socket. Errors thrown by the resolution store propagate unchanged.
 */
export async function authenticateBearer(deps: BearerAuthenticationDependencies,
  request: BearerAuthenticationRequest): Promise<BearerAuthenticationResult> {
  const match = /^Bearer ([^\s]+)$/.exec(request.authorization ?? '');
  if (!match) return { ok: false, rejection: { status: 401, error: 'unauthorized' } };
  const failed = (status: number, error: string): BearerAuthenticationResult => ({ ok: false,
    rejection: failedCredential(deps.budgets, 'auth-resolution', request.serverRemoteAddress, status, error) });
  let actor: AuthenticatedSubject;
  try { actor = await deps.verifyToken(match[1]!); }
  catch (error) {
    if (deps.isUnavailable(error)) {
      return { ok: false, rejection: { status: 503, error: request.unavailableError ?? 'identity_unavailable' } };
    }
    deps.onRejected?.(error);
    return failed(401, 'unauthorized');
  }
  if (request.firstParty && actor.client !== 'accesslobby-web') return failed(403, 'first_party_only');
  if (!actor.sid && (request.requireSession || actor.client === 'accesslobby-web')) return failed(401, 'missing_session');
  if (actor.sid && deps.isRevoked && await deps.isRevoked(actor.issuer, actor.sid, actor.authTime)) return failed(401, 'session_ended');
  const person = await deps.resolve(actor);
  if (person.status !== 'active') return failed(403, 'identity_suspended');
  if (!isCurrentPersonAuthentication(person, actor)) return failed(401, 'session_ended');
  // Own shared logout (no isRevoked) stays possible after another device ended this sign-in.
  if (deps.isRevoked && !isCurrentDevice(person.deviceCutoff, actor)) return failed(401, 'session_ended');
  const decision = request.charge({ personId: person.id, clientId: actor.client });
  if (!decision.allowed) return { ok: false, rejection: budgetRejection(decision) };
  return { ok: true, actor, person };
}

/** Thrown from inside capability work when the verified subject's bucket is empty. */
export class CapabilityBudgetDenied extends Error {
  constructor(readonly decision: BudgetDenial) { super('request_budget_exceeded'); }
}
/** Called by the capability store once the receipt verified, before further work. */
export type CapabilityAdmission = (subject: VerifiedBudgetSubject) => void;
export type CapabilityAttemptResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; rejection: Rejection }>
  | Readonly<{ ok: false; error: unknown }>;

/**
 * Run peer-session capability work. A receipt that verifies is charged to its
 * durable person and client, so one peer or person cannot starve others. A
 * receipt that fails before verification is charged to the server socket and
 * becomes 429 once that failure bucket is exhausted. Other errors return for
 * the caller's existing mapping.
 */
export async function attemptCapability<T>(budgets: RequestBudgets, serverRemoteAddress: string | undefined,
  work: (admit: CapabilityAdmission) => Promise<T>, isInvalidCredential: (error: unknown) => boolean,
): Promise<CapabilityAttemptResult<T>> {
  let verified = false;
  const admit: CapabilityAdmission = subject => {
    verified = true;
    const decision = budgets.decideVerified('capability', subject);
    if (!decision.allowed) throw new CapabilityBudgetDenied(decision);
  };
  try { return { ok: true, value: await work(admit) }; }
  catch (error) {
    if (error instanceof CapabilityBudgetDenied) return { ok: false, rejection: budgetRejection(error.decision) };
    if (!verified && isInvalidCredential(error)) {
      const decision = budgets.decideAnonymous('capability', serverRemoteAddress);
      if (!decision.allowed) return { ok: false, rejection: budgetRejection(decision) };
    }
    return { ok: false, error };
  }
}
