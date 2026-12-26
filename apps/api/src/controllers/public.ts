import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { failedCredential, sendRejection } from '../request-budget-gate.js';
import { randomUUID } from 'node:crypto';
import { OrganizationError } from '../organizations.js';
import { ApplicationError } from '../applications.js';
import { peerSessionContract, peerSessionContracts } from '../peer-sessions.js';
import { OperatorError } from '../operators.js';
import { registrationOpen } from '../platform-registration.js';
import { validSignupClientId } from '../application-signup.js';
import { parseVisit } from '../page-speed.js';
import {
  settings, requestBudgets, directoryBudgets, pictureBudgets, speedBudgets,
  pool, organizationDirectory, directoryVisibility, pageView, publicRecovery,
  applicationLogo, platformRegistration, applicationSignup, applicationSupport, legalLinks,
  pageSpeed, applicationDirectory, applicationPictures, alerts
} from '../services.js';
import { RequestHandling } from './request-handling.js';

/** Routes without sign-in: health, capabilities, sign-up state, legal links, app logos and the public directory. */
@Controller()
export class PublicController extends RequestHandling {
  /** The last minute's directory counts are written before the process ends. */
  async onApplicationShutdown() { await directoryVisibility.flush(); await pageSpeed.flush(); }

  @Get('health/live')
  live() { return { status: 'ok', version: settings.version }; }

  @Get('health/ready')
  async ready(@Res() res: any) {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready', version: settings.version }); }
    catch { res.status(503).json({ status: 'unavailable' }); }
  }

  /** Read by the scheduled uptime check. In-memory and coarse: no counts or causes. */
  @Get('health/alerts')
  alertState(@Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    return res.json(alerts.status());
  }

  @Get('v1/consumer-capabilities')
  capabilities(@Req() req: any, @Res() res: any) {
    res.setHeader('cache-control', 'no-store');
    if (!this.acceptBudget(res, requestBudgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    return res.json({ contract: 'accesslobby.consumer-capabilities.v0.1', peerSessions: peerSessionContract,
      peerSessionVersions: peerSessionContracts });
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

  /** SPD-001: one visit's speed, sent by the website without anything about the visitor. */
  @Post('v1/public/page-speed')
  addPageSpeed(@Req() req: any, @Res() res: any, @Body() body: any) {
    res.setHeader('cache-control', 'no-store');
    if (!this.acceptBudget(res, speedBudgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    const visit = parseVisit(body);
    if (!visit) return res.status(400).json({ error: 'invalid_page_speed' });
    pageSpeed.add(visit);
    return res.status(204).end();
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

  /** DIR-001. Public, unauthenticated: only apps whose owner chose to be listed. */
  @Get('v1/public/applications/:clientId')
  publicApplication(@Req() req: any, @Res() res: any, @Param('clientId') clientId: string) {
    return this.withPublicDirectory(req, res, () => applicationDirectory.publishedApplication(clientId, false, pageView(req)));
  }

  @Get('v1/public/applications')
  publicApplications(@Req() req: any, @Res() res: any) {
    return this.withPublicDirectory(req, res, () => applicationDirectory.published(req.query));
  }

  /** DIR-004. Public, unauthenticated: one search across listed apps and organizations. */
  @Get('v1/public/directory')
  publicDirectory(@Req() req: any, @Res() res: any) {
    return this.withPublicDirectory(req, res, () => organizationDirectory.search(req.query, false, pageView(req)));
  }

  /** DIR-005. One picture of a listed app, under the same conditions as its page. */
  @Get('v1/public/directory/pictures/:pictureId')
  publicDirectoryPicture(@Req() req: any, @Res() res: any, @Param('pictureId') pictureId: string) {
    return this.withPublicDirectory(req, res, () => applicationPictures.published(pictureId), pictureBudgets, this.sendPicture(res));
  }

  @Get('v1/public/directory/organizations/:publicId')
  publicDirectoryOrganization(@Req() req: any, @Res() res: any, @Param('publicId') publicId: string) {
    return this.withPublicDirectory(req, res, () => organizationDirectory.published(publicId, false, pageView(req)));
  }

  // REC-001: signed out, so the recovery key in the body is the credential.
  @Post('v1/public/account-recovery')
  @HttpCode(200)
  publicRecoveryRequest(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withRecoveryKey(req, res, () => publicRecovery.request(body));
  }

  @Post('v1/public/account-recovery/status')
  @HttpCode(200)
  publicRecoveryStatus(@Req() req: any, @Res() res: any, @Body() body: unknown) {
    return this.withRecoveryKey(req, res, () => publicRecovery.status(body));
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

  /** DEV-004. Public: where people get help with one app. Says nothing about why an app is not listed. */
  @Get('v1/app-support/:clientId')
  async publishedSupport(@Res() res: any, @Param('clientId') clientId: string) {
    try {
      const support = await applicationSupport.published(clientId);
      res.setHeader('cache-control', 'public, max-age=60');
      return support ? res.json(support) : res.status(404).json({ error: 'application_not_found' });
    } catch { res.setHeader('cache-control', 'no-store'); return res.status(503).json({ error: 'application_support_unavailable' }); }
  }

  /** Only a refused key is charged to the shared socket, so a flood cannot block someone who holds a real one. */
  private async withRecoveryKey(req: any, res: any, work: () => Promise<{ changed: boolean; request: { id: string } }>) {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId); res.setHeader('cache-control', 'no-store');
    try {
      const result = await work();
      if (result.changed) console.info(JSON.stringify({ event: 'account.recovery_requested', requestId, recoveryRequest: result.request.id }));
      return res.json({ ...result, requestId });
    } catch (error) {
      if (error instanceof OperatorError) {
        if (error.status !== 401) return res.status(error.status).json({ error: error.code, requestId });
        console.warn(JSON.stringify({ event: 'account.recovery_key_refused', requestId }));
        return sendRejection(res, failedCredential(requestBudgets, 'auth-resolution', req.socket?.remoteAddress, 401, error.code), requestId);
      }
      console.error(JSON.stringify({ event: 'account.recovery_unavailable', requestId }));
      return res.status(503).json({ error: 'recovery_unavailable', requestId });
    }
  }

  /** Never stored by shared caches, so taking a listing down shows at once. */
  private async withPublicDirectory<T>(req: any, res: any, work: () => Promise<T>, budgets = directoryBudgets, write: (value: T) => unknown = value => res.json(value)) {
    res.setHeader('cache-control', 'no-store');
    if (!this.acceptBudget(res, budgets.decideAnonymous('capability', req.socket?.remoteAddress))) return;
    try { return await write(await work()); }
    catch (error) {
      if (error instanceof ApplicationError || error instanceof OrganizationError) return res.status(error.status).json({ error: error.code });
      return res.status(503).json({ error: 'directory_unavailable', requestId: randomUUID() });
    }
  }
}
