import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { registrationOpen } from '../platform-registration.js';
import { validSignupClientId } from '../application-signup.js';
import {
  settings, requestBudgets, pool, applicationLogo, platformRegistration,
  applicationSignup, legalLinks
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Unauthenticated routes: health, capabilities, sign-up state, legal links and app logos. */
@Controller()
export class PublicController extends RequestHandling {
  @Get('health/live')
  live() { return { status: 'ok', version: settings.version }; }

  @Get('health/ready')
  async ready(@Res() res: any) {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready', version: settings.version }); }
    catch { res.status(503).json({ status: 'unavailable' }); }
  }

  @Get('v1/consumer-capabilities')
  capabilities(@Req() req: any, @Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    if (!this.acceptBudget(res, requestBudgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    return res.json({ contract: 'accesslobby.consumer-capabilities.v0.1', peerSessions: 'accesslobby.peer-session.v0.1' });
  }

  /** The sign-in gateway asks this before any request that creates an account,
   * and the web app before offering one. Only success admits; a refusal, an
   * error or an unreachable API does not. Cached, so it cannot load the database. */
  // ADR 033: with client_id (the app that started sign-in), that app's own
  // sign-up must be open too. Any other client_id value is ignored, so the
  // AccessLobby switch alone decides; app entry still enforces membership.
  // PUBLIC_REGISTRATION_ENABLED=false (the realm's registration is off) closes
  // it for everyone first, so no app is told sign-up is open when it is not.
  @Get('v1/public/registration')
  async publicRegistration(@Req() req: any, @Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    const client = req.query?.client_id;
    try {
      const open = await registrationOpen(settings.publicRegistrationEnabled, platformRegistration,
        validSignupClientId(client) ? () => applicationSignup.admitsClient(client) : undefined);
      return res.status(open ? 204 : 403).end();
    } catch { return res.status(503).end(); }
  }

  // Public, unauthenticated: where the privacy notice and terms are hosted.
  // Socket-charged like the capability document; first-party web caches it.
  @Get('v1/legal-links')
  async publicLegalLinks(@Req() req: any, @Res() res: any) {
    if (!this.acceptBudget(res, requestBudgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    try {
      const links = await legalLinks.public();
      res.setHeader('cache-control', 'public, max-age=60');
      return res.json(links);
    } catch {
      res.setHeader('cache-control', 'no-store');
      return res.status(503).json({ error: 'legal_links_unavailable', requestId: randomUUID() });
    }
  }

  /** Public branding for sign-in pages; says nothing about why an app has no logo. */
  @Get('v1/app-logos/:clientId')
  async publishedLogo(@Res() res: any, @Param('clientId') clientId: string) {
    res.setHeader('x-content-type-options', 'nosniff');
    try {
      const png = await applicationLogo.published(clientId);
      res.setHeader('cache-control', 'public, max-age=300');
      if (!png) return res.status(404).end();
      return res.type('image/png').send(png);
    } catch { res.setHeader('cache-control', 'no-store'); return res.status(503).end(); }
  }
}
