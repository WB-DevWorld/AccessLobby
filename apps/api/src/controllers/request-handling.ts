import { Inject } from '@nestjs/common';
import { lockRequestAuthentication, RequestAuthenticationError } from '../request-authentication.js';
import type { PrivateBudgetClass, RequestBudgetDecision } from '../request-budget.js';
import { authenticateBearer, sendRejection } from '../request-budget-gate.js';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedSubject, VerifyToken } from '../auth.js';
import type { IdentityStore } from '../identity.js';
import { OrganizationError } from '../organizations.js';
import { ApplicationError, ClientRegistryUnavailable } from '../applications.js';
import { PeerSessionError } from '../peer-sessions.js';
import { OperatorError } from '../operators.js';
import { assertOperatorAssurance } from '../operator-assurance.js';
import { settings, requestBudgets, pool, revocations, operators } from '../services.js';

/** Bearer, person, session, operator and request-budget checks shared by every controller. */
export abstract class RequestHandling {
  constructor(@Inject('VERIFY') protected readonly verifyToken: VerifyToken,
    @Inject('STORE') protected readonly identities: IdentityStore) {}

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
      const result = await work(id, requestId, actor);
      const after = await operators.access(id, actor);
      assertOperatorAssurance(actor, after.roles, settings.operatorMfaRequired);
      return result;
    }, true, write, budgetClass);
  }

  protected acceptBudget(res: any, decision: RequestBudgetDecision, requestId?: string): boolean {
    if (decision.allowed) return true;
    res.setHeader('cache-control', 'no-store');
    res.setHeader('retry-after', String(decision.retryAfterSeconds));
    res.status(decision.status).json({ error: decision.error, ...(requestId ? { requestId } : {}) });
    return false;
  }
}
