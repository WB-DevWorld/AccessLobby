import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PublicController } from './controllers/public.js';
import { SessionsController } from './controllers/sessions.js';
import { AccountController } from './controllers/account.js';
import { ApiController } from './controllers/api.js';
import { settings, store, verify } from './services.js';

@Module({ controllers: [
  PublicController, SessionsController, AccountController, ApiController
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
    console.warn(JSON.stringify({ event: res.statusCode >= 500 ? 'http.server_error' : 'http.slow_request',
      method: req.method, route, status: res.statusCode, milliseconds }));
  });
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  next();
});
// Stage A has no external preview, even if a stale environment flag is supplied.
app.use('/v1/preview', (_req: any, res: any) => {
  res.setHeader('cache-control', 'no-store');
  return res.status(404).json({ error: 'not_found' });
});
// An app logo of up to 256 KB arrives as base64 inside JSON.
app.useBodyParser('json', { limit: '400kb' });
app.enableShutdownHooks();
await app.listen(settings.port, '0.0.0.0');
