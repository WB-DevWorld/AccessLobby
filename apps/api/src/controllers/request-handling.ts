import { Inject } from '@nestjs/common';
import { lockRequestAuthentication, RequestAuthenticationError } from '../request-authentication.js';
import type { PrivateBudgetClass, RequestBudgetDecision } from '../request-budget.js';
import { authenticateBearer, sendRejection } from '../request-budget-gate.js';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedSubject, VerifyToken } from '../auth.js';
import type { IdentityStore } from '../identity.js';
import { OrganizationError, validId } from '../organizations.js';
import { ApplicationError, ClientRegistryUnavailable } from '../applications.js';
import { PeerSessionError } from '../peer-sessions.js';
import { OperatorError } from '../operators.js';
import { assertOperatorAssurance } from '../operator-assurance.js';
import { withPersonNames } from '../person-names.js';
import type { PictureFile } from '../application-pictures.js';
import type { ConnectionSignal } from '../application-connection.js';
import { closedByOpenMerge } from '../account-merge.js';
import { outsideAppsEnabled } from '../sharing-permissions.js';
import { settings, requestBudgets, pool, revocations, operators, connectionSignals } from '../services.js';

/** Bearer, person, session, operator and request-budget checks shared by every controller. */
export abstract class RequestHandling {
  constructor(@Inject('VERIFY') protected readonly verifyToken: VerifyToken,
    @Inject('STORE') protected readonly identities: IdentityStore) {}

  /** DEV-002: note the outcome of one step for the app's managers, then pass it on unchanged. */
  protected async withSignal<T>(client: string, signal: ConnectionSignal, work: () => Promise<T>): Promise<T> {
    try {
      const value = await work();
      connectionSignals.accepted(client, signal);
      return value;
    } catch (error) {
      if (error instanceof ApplicationError || error instanceof PeerSessionError) connectionSignals.refused(client, signal, error.code);
      throw error;
    }
  }

  protected async withPerson(req: any, res: any,
    work: (id: string, requestId: string, actor: AuthenticatedSubject) => Promise<unknown>, firstParty = false,
    write?: (value: unknown) => unknown, budgetClass?: PrivateBudgetClass) {
    const requestId = typeof req.headers['x-request-id'] === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(req.headers['x-request-id'])
      ? req.headers['x-request-id'] : randomUUID();
    res.setHeader('x-request-id', requestId);
    res.setHeader('cache-control', 'no-store');
    try {
      // Only a failed bearer, wrong client, ended session or suspended person is
      // charged to the socket-keyed auth-resolution class. A verified current
      // person is charged only to the private class below, never to a shared
      // proxy/BFF socket that unauthenticated callers can exhaust.
      const authenticated = await authenticateBearer({ budgets: requestBudgets, verifyToken: this.verifyToken,
        isUnavailable: error => error instanceof ClientRegistryUnavailable,
        isRevoked: (issuer, sid, authTime) => revocations.isRevoked(issuer, sid, authTime), resolve: actor => this.identities.resolve(actor),
        onRejected: error => console.warn(JSON.stringify({ event: 'identity.rejected', requestId, kind: error instanceof Error ? error.name : 'Error' })),
      }, { authorization: req.headers.authorization, serverRemoteAddress: req.socket?.remoteAddress, firstParty,
        charge: subject => requestBudgets.decidePrivate(budgetClass ?? (req.method === 'GET' ? 'private-read' : 'invitation-write'), subject) });
      if (!authenticated.ok) return sendRejection(res, authenticated.rejection, requestId);
      const { actor, person } = authenticated;
      const result = await work(person.id, requestId, actor);
      // Domain mutations check authority inside their own transactions. This
      // final bounded read also covers responses with later metadata enrichment.
      const responseDb = await pool.connect();
      try {
        await responseDb.query('BEGIN');
        await lockRequestAuthentication(responseDb, person.id, actor);
        await responseDb.query('COMMIT');
      } catch (error) { await responseDb.query('ROLLBACK'); throw error; }
      finally { responseDb.release(); }
      console.info(JSON.stringify({ event: 'identity.resolved', requestId, client: actor.client }));
      return write ? await write(result) : res.json(result);
    } catch (error) {
      if (error instanceof RequestAuthenticationError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof OrganizationError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof ApplicationError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof PeerSessionError) return res.status(error.status).json({ error: error.code, requestId });
      if (error instanceof OperatorError) return res.status(error.status).json({ error: error.code, requestId });
      console.error(JSON.stringify({ event: 'identity.unavailable', requestId }));
      return res.status(503).json({ error: 'identity_unavailable', requestId });
    }
  }

  /** Every platform route uses this explicit wrapper. A path spelling or token
   * role cannot substitute for the current database grant and signed assurance. */
  protected async withOperatorPerson(req: any, res: any,
    work: (id: string, requestId: string, actor: AuthenticatedSubject) => Promise<unknown>,
    write?: (value: unknown) => unknown, budgetClass?: PrivateBudgetClass) {
    return this.withPerson(req, res, async (id, requestId, actor) => {
      const before = await operators.access(id, actor);
      assertOperatorAssurance(actor, before.roles, settings.operatorMfaRequired);
      // NAM-002: files and pictures carry their own names; every other answer gets them here.
      const answer = await work(id, requestId, actor), result = write ? answer : await withPersonNames(pool, answer);
      const after = await operators.access(id, actor);
      assertOperatorAssurance(actor, after.roles, settings.operatorMfaRequired);
      return result;
    }, true, write, budgetClass);
  }

  /**
   * MRG-001. An account that a merge closed may still sign in to undo it. The
   * same bearer, session and budget checks apply; only here does "suspended"
   * pass, and only while that merge can be undone. The store checks it again
   * under its own locks.
   */
  protected async withClosedAccount(req: any, res: any, work: (id: string, actor: AuthenticatedSubject) => Promise<unknown>) {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId); res.setHeader('cache-control', 'no-store');
    try {
      const authenticated = await authenticateBearer({ budgets: requestBudgets, verifyToken: this.verifyToken,
        isUnavailable: error => error instanceof ClientRegistryUnavailable,
        isRevoked: (issuer, sid, authTime) => revocations.isRevoked(issuer, sid, authTime),
        resolve: async actor => {
          const person = await this.identities.resolve(actor);
          // An account that is open has its own routes: here it is refused like any suspended one.
          return { ...person, status: person.status === 'suspended' && await closedByOpenMerge(pool, person.id) ? 'active' as const : 'suspended' as const };
        },
      }, { authorization: req.headers.authorization, serverRemoteAddress: req.socket?.remoteAddress, firstParty: true,
        charge: subject => requestBudgets.decidePrivate(req.method === 'GET' ? 'private-read' : 'invitation-write', subject) });
      if (!authenticated.ok) return sendRejection(res, authenticated.rejection, requestId);
      return res.json(await work(authenticated.person.id, authenticated.actor));
    } catch (error) {
      if (error instanceof OperatorError) return res.status(error.status).json({ error: error.code, requestId });
      console.error(JSON.stringify({ event: 'account.merge_undo_unavailable', requestId }));
      return res.status(503).json({ error: 'identity_unavailable', requestId });
    }
  }

  /** Only ever the two picture types that were checked when the picture was added. */
  protected sendPicture(res: any) {
    return (value: unknown) => {
      const { type, image } = value as PictureFile;
      res.setHeader('x-content-type-options', 'nosniff');
      return res.type(type).send(image);
    };
  }

  protected acceptBudget(res: any, decision: RequestBudgetDecision, requestId?: string): boolean {
    if (decision.allowed) return true;
    res.setHeader('cache-control', 'no-store');
    res.setHeader('retry-after', String(decision.retryAfterSeconds));
    res.status(decision.status).json({ error: decision.error, ...(requestId ? { requestId } : {}) });
    return false;
  }

  // CNS-001: a person's choices about outside companies. Not found while AccessLobby is closed to them.
  protected withSharing(req: any, res: any, work: (id: string, actor: AuthenticatedSubject) => Promise<unknown>) {
    return this.withPerson(req, res, (id, _requestId, actor) => {
      if (!outsideAppsEnabled()) throw new OperatorError(404, 'not_found');
      if (Object.keys(req.query).length) throw new OperatorError(400, 'invalid_sharing_query');
      return work(id, actor);
    }, true);
  }

  protected id(value: string) {
    if (!validId(value)) throw new OrganizationError(400, 'invalid_id');
    return value;
  }
}
