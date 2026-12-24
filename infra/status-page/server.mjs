import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createPage, data } from './page.mjs';
import { services } from './services.mjs';
import { prometheus, readChecks, readHistory, view } from './status.mjs';

/** Visitors only ever get the last result. No request reaches the monitoring stack. */
export function start({ client, tokens, notice, port, now = Date.now, every = 30_000 }) {
  const page = createPage(tokens, notice);
  let checks = null, history = null, historyAt = 0, failing = false, busy = false;
  const refresh = async () => {
    if (busy) return;
    busy = true;
    try {
      checks = await readChecks(client, services, now());
      if (now() - historyAt >= 300_000 || !history) { history = await readHistory(client, services, now()); historyAt = now(); }
      if (failing) console.log(JSON.stringify({ event: 'status.checks_readable' }));
      failing = false;
    } catch (error) {
      if (!failing) console.error(JSON.stringify({ event: 'status.checks_unreadable', reason: error.message }));
      failing = true;
    } finally { busy = false; }
  };
  const server = createServer((request, response) => {
    const answer = (code, type, body, headers = {}) => {
      response.writeHead(code, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'strict-transport-security': 'max-age=31536000', ...headers });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') return answer(405, 'text/plain', 'Method not allowed\n', { allow: 'GET, HEAD' });
    const path = request.url.split('?', 1)[0];
    if (path === '/') return answer(200, 'text/html', page.render(view(services, checks, history, now())), { 'content-security-policy': page.policy });
    if (path === '/status.json') return answer(200, 'application/json', JSON.stringify(data(view(services, checks, history, now()))), { 'access-control-allow-origin': '*' });
    if (path === '/healthz') return answer(200, 'text/plain', 'ok\n');
    return answer(404, 'text/plain', 'Not found\n');
  });
  const ready = refresh();
  const timer = setInterval(refresh, every);
  server.on('close', () => clearInterval(timer));
  server.listen(port);
  return { server, ready, refresh };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server } = start({
    client: prometheus(process.env.PROMETHEUS_URL ?? 'http://prometheus:9090'),
    tokens: JSON.parse(readFileSync(new URL('./tokens.json', import.meta.url), 'utf8')),
    notice: (process.env.STATUS_NOTICE ?? '').trim().slice(0, 500), port: 8080,
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
}
