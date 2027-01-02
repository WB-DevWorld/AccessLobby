import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PublicController } from './controllers/public.js';
import { SessionsController } from './controllers/sessions.js';
import { AccountController } from './controllers/account.js';
import { MachinesController } from './controllers/machines.js';
import { AdminPeopleController } from './controllers/admin-people.js';
import { AdminApplicationsController } from './controllers/admin-applications.js';
import { AdminPlatformController } from './controllers/admin-platform.js';
import { ApplicationsController } from './controllers/applications.js';
import { OrganizationsController } from './controllers/organizations.js';
import { OrganizationAppsController } from './controllers/organization-apps.js';
import { keepIdleConnections } from './idle-connections.js';
import { alerts, directoryVisibility, pageSpeed, settings, store, verify } from './services.js';

@Module({ controllers: [
  PublicController, SessionsController, AccountController, MachinesController,
  AdminPeopleController, AdminApplicationsController, AdminPlatformController, ApplicationsController,
  OrganizationsController, OrganizationAppsController
], providers: [
  { provide: 'VERIFY', useValue: verify }, { provide: 'STORE', useValue: store }
] })
class AppModule {}

const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
// Do not announce the framework, and give every response (JSON, CSV, PNG and
// errors alike) headers that stop browsers sniffing, framing or rendering it as a page.
app.disable('x-powered-by');
app.use((req: any, res: any, next: () => void) => {
  // Server failures and slow requests leave one line with the route template
  // (never the raw path, query, headers or body), so incidents can be found.
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const milliseconds = Number((process.hrtime.bigint() - started) / 1_000_000n);
    if (res.statusCode < 500 && milliseconds < 1000) return;
    const route = typeof req.route?.path === 'string' ? req.route.path : 'unmatched';
    // The uptime check already watches readiness.
    if (res.statusCode >= 500 && !route.endsWith('health/ready')) alerts.recordServerError();
    console.warn(JSON.stringify({ event: res.statusCode >= 500 ? 'http.server_error' : 'http.slow_request',
      method: req.method, route, status: res.statusCode, milliseconds }));
  });
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('strict-transport-security', 'max-age=31536000');
  res.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  next();
});
// Stage A has no external preview, even if a stale environment flag is supplied.
app.use('/v1/preview', (_req: any, res: any) => {
  res.setHeader('cache-control', 'no-store');
  return res.status(404).json({ error: 'not_found' });
});
// An app logo of up to 256 KB arrives as base64 inside JSON.
// Staff directories send SCIM's own JSON type (SCIM-001).
app.useBodyParser('json', { limit: '400kb', type: ['application/json', 'application/scim+json'] });
// Ends the program itself. NestJS otherwise sends itself the signal again, which a container's first program ignores.
app.enableShutdownHooks(undefined, { useProcessExit: true });
directoryVisibility.start();
pageSpeed.start();
keepIdleConnections(app.getHttpServer());
await app.listen(settings.port, '0.0.0.0');
