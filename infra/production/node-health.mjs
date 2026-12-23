/** node-health in compose.production-app.yaml: is this server fit for visitors?
 * GET /health answers 200 only while the website, the API and sign-in on this
 * server all answer. The load balancer reads it. The answer names nothing; the
 * log names a check when its result changes.
 *
 * Both servers use the same databases. While the live copy takes over, for up
 * to 30 seconds, no server can reach them. That must not take both servers out
 * of use, so the API may be without its databases for a minute. */
import { createServer } from 'node:http';

const checks = {
  website: 'http://web:3000/robots.txt',
  api: 'http://accesslobby-api:3001/health/live',
  databases: 'http://accesslobby-api:3001/health/ready',
  signIn: 'http://iam-gateway:8080/realms/accesslobby-first-party/.well-known/openid-configuration',
};
const databaseGrace = 60_000;
const last = {};
let running, checkedAt = 0, databasesAt = -Infinity, healthy = false;

async function check() {
  const results = await Promise.all(Object.entries(checks).map(async ([name, url]) => {
    let passed = false;
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2000) });
      await response.arrayBuffer();
      passed = response.ok;
    } catch { /* Not answering is the result. */ }
    if (last[name] !== passed) console.info(JSON.stringify({ check: name, passed }));
    last[name] = passed;
    return [name, passed];
  }));
  if (last.databases) databasesAt = Date.now();
  healthy = results.every(([name, passed]) => passed || (name === 'databases' && Date.now() - databasesAt < databaseGrace));
  checkedAt = Date.now();
}

// One round at a time, at most once a second, however many load balancer units ask.
const current = async () => {
  if (Date.now() - checkedAt > 1000) await (running ??= check().finally(() => { running = undefined; }));
  return healthy;
};

const server = createServer(async (request, response) => {
  const known = request.method === 'GET' && ['/health', '/live'].includes(request.url);
  const status = !known ? 404 : request.url === '/live' || await current() ? 200 : 503;
  response.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store', connection: 'close' });
  response.end(status === 200 ? 'ok\n' : 'unavailable\n');
});
server.listen(8081, '0.0.0.0');
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
