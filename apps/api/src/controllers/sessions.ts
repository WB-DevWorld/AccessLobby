import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import { RequestAuthenticationError } from '../request-authentication.js';
import { attemptCapability, authenticateBearer, sendRejection } from '../request-budget-gate.js';
import { createHash, randomUUID } from 'node:crypto';
import { ClientRegistryUnavailable } from '../applications.js';
import { PeerSessionError } from '../peer-sessions.js';
import {
  settings, requestBudgets, verifyLogout, revocations, peerSessions,
  personEmailLookup, personNames, accountConnections, accountRecovery, accountMerges, ownerRequests, connectionSignals
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Identity and session routes that connected apps and the sign-in service call. */
@Controller()
export class SessionsController extends RequestHandling {
  @Get('v1/me')
  async me(@Req() req: any, @Res() res: any) {
    return this.withPerson(req, res, async (id, requestId, actor) => {
      // ADR 032: remember which apps this person uses. Never blocks sign-in.
      try { await accountConnections.record(id, actor); }
      catch { console.warn(JSON.stringify({ event: 'account.connection_record_failed', requestId })); }
      // PPL-001: so an operator can find this account by its address. Never blocks sign-in either.
      try { await personEmailLookup.record(id, actor); }
      catch { console.warn(JSON.stringify({ event: 'person.email_lookup_record_failed', requestId })); }
      // OWN-003: an owner who signs in anywhere ends a request to replace them. Never blocks sign-in; the next one tries again.
      let ownerRequest = null;
      try { ownerRequest = await ownerRequests.signedIn(id); }
      catch { console.warn(JSON.stringify({ event: 'organization.owner_return_failed', requestId })); }
      // NAM-002: so operators and app managers read a name instead of an ID.
      try { await personNames.record(id, actor); }
      catch { console.warn(JSON.stringify({ event: 'person.name_record_failed', requestId })); }
      connectionSignals.accepted(actor.client, 'identity');
      return {
      contract: 'accesslobby.identity.v0.1', person: { id, status: 'active' }, requestId,
      // REC-001, REG-002: only the AccessLobby website learns this, for the person's own pages.
      ...(actor.client === 'accesslobby-web' ? Object.assign(ownerRequest ? { ownerRequest } : {}, ...await Promise.all([accountRecovery.websiteNotes(id), accountMerges.websiteNotes(id)])) : {}),
      ...(['1', '2'].includes(req.headers['x-accesslobby-session-receipt']) ?
        { peerSession: await this.withSignal(actor.client, 'receipt', () => peerSessions.issue(actor, id, req.headers['x-accesslobby-session-receipt'] === '2')) } : {}),
      };
    });
  }

  @Post('v1/peer-sessions/status')
  peerSessionStatus(@Req() req: any, @Res() res: any) { return this.peerSession(req, res, false); }

  @Post('v1/peer-sessions/end')
  peerSessionEnd(@Req() req: any, @Res() res: any) { return this.peerSession(req, res, true); }

  @Post('v1/session/end')
  async endBrowserSession(@Req() req: any, @Res() res: any) {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId); res.setHeader('cache-control', 'no-store');
    if (Object.keys(req.body ?? {}).length) return res.status(401).json({ error: 'unauthorized', requestId });
    try {
      // A failed bearer is charged to the socket; a verified one only to its
      // person and client, so failures from a shared proxy socket cannot block
      // another person's sign-out.
      const authenticated = await authenticateBearer({ budgets: requestBudgets, verifyToken: this.verifyToken,
        isUnavailable: error => error instanceof ClientRegistryUnavailable, resolve: actor => this.identities.resolve(actor),
      }, { authorization: req.headers.authorization, serverRemoteAddress: req.socket?.remoteAddress, requireSession: true,
        unavailableError: 'session_service_unavailable',
        charge: subject => requestBudgets.decideVerified('auth-resolution', subject) });
      if (!authenticated.ok) return sendRejection(res, authenticated.rejection, requestId);
      const { actor, person } = authenticated;
      const event = 'self-end:' + createHash('sha256').update(JSON.stringify([actor.issuer, actor.client, actor.sid,
        // Typing the password again keeps the sid, so each sign-in time ends once.
        ...(actor.authTime === undefined ? [] : [actor.authTime])])).digest('hex');
      await revocations.revokeAuthenticated(actor, person.id, event);
      connectionSignals.accepted(actor.client, 'sign_out');
      return res.status(200).json({ contract: 'accesslobby.browser-session.v0.1', ended: true, requestId });
    } catch (error) {
      if (error instanceof RequestAuthenticationError) return res.status(error.status).json({ error: error.code, requestId });
      return res.status(503).json({ error: 'session_service_unavailable', requestId });
    }
  }

  @Post('v1/backchannel-logout')
  async backchannel(@Req() req: any, @Res() res: any) {
    if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      return res.status(415).send('Expected form data');
    }
    const token = req.body?.logout_token;
    if (typeof token !== 'string' || token.length > 16384) return res.status(400).send('Invalid logout token');
    let logout;
    try { logout = await verifyLogout(token); }
    catch { return res.status(400).send('Invalid logout token'); }
    try {
      if (!await revocations.revoke(settings.issuer, logout.sid, logout.jti)) return res.status(400).send('Replay rejected');
      return res.status(200).send('OK');
    } catch { return res.status(503).send('Session service unavailable'); }
  }

  private async peerSession(req: any, res: any, end: boolean) {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId); res.setHeader('cache-control', 'no-store');
    const match = /^PeerSession ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    const client = req.headers['x-accesslobby-client-id'];
    if (!match || typeof client !== 'string' || Object.keys(req.body ?? {}).length) {
      return res.status(401).json({ error: 'invalid_peer_session', requestId });
    }
    // An invalid receipt is charged to the socket; a matching receipt only to its
    // durable person and verified client, before any further policy work.
    const outcome = await attemptCapability(requestBudgets, req.socket?.remoteAddress,
      async (admit): Promise<object> => end ? peerSessions.end(match[1]!, client, admit) : peerSessions.status(match[1]!, client, admit,
        req.headers['x-accesslobby-session-activity'] === 'background'),
      error => error instanceof PeerSessionError && error.status === 401);
    if (outcome.ok) {
      connectionSignals.accepted(client, end ? 'sign_out' : 'session_check');
      return res.status(200).json({ ...outcome.value, requestId });
    }
    if ('rejection' in outcome) return sendRejection(res, outcome.rejection, requestId);
    const known = outcome.error instanceof PeerSessionError;
    return res.status(known ? (outcome.error as PeerSessionError).status : 503)
      .json({ error: known ? (outcome.error as PeerSessionError).code : 'session_service_unavailable', requestId });
  }
}
