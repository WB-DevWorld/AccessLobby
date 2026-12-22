import type { Instrumentation } from 'next';
import { recordServerError } from './lib/server-errors';

/** One line per unhandled server error: the route template and digest, never
 * the raw path, query, headers or message. */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  recordServerError();
  const digest = typeof error === 'object' && error !== null && 'digest' in error ? String(error.digest) : undefined;
  console.error(JSON.stringify({ event: 'web.server_error', method: request.method, route: context.routePath,
    type: context.routeType, digest }));
};
