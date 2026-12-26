/** Joined HTTP/browser qualification in the caller's disposable loopback
 * PostgreSQL/API/production Next fixture. No new signer, live identity, engine,
 * realm or protected host is selected. The caller drops its owned schema. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export async function runProductionAuthorizationSmoke({ browser, pool, issuer, apiOrigin, origin, mint, contextFor, check, noPrivateValues }) {
  for (const endpoint of [issuer, apiOrigin, origin]) {
    const url = new URL(endpoint);
    assert(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password && !url.search && !url.hash,
      'Production qualification requires owned loopback endpoints');
  }
  assert(new URL(origin).origin === origin && new URL(apiOrigin).origin === apiOrigin, 'Expected plain fixture origins');
  const schema = (await pool.query('SELECT current_schema() AS schema')).rows[0].schema;
  assert(/^al(?:admin|iso)_[a-f0-9]{16}$/.test(schema), 'Expected the caller-owned isolated qualification schema');
  const { manageOperatorRole } = await import(pathToFileURL(resolve(root, 'apps/api/dist/manage-operator.js')).href);
  const tag = 'production-auth-' + randomBytes(5).toString('hex'), secrets = new Set(), contexts = [];
  const operator = { id: randomUUID(), subject: randomUUID() }, target = randomUUID(), controlTarget = randomUUID();
  const organizationId = randomUUID(), privateReference = tag + '-private-audit';
  let runtimeErrors = 0, httpFences = 0, privateCacheEntries = 0;
  const privateAbsent = value => {
    noPrivateValues(value); const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert(!text.includes(secret), 'Private qualification authentication reached output');
  };
  secrets.add(operator.subject);
  await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[operator.id, target, controlTarget]]);
  await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, operator.subject, operator.id]);
  await manageOperatorRole(pool, operator.id, 'grant', 'identity_operator', tag + '-approved-owner');
  await pool.query('INSERT INTO organizations(id,name,created_by) VALUES($1,$2,$3)', [organizationId, tag + ' private organization', operator.id]);
  await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active'),($1,$3,'member','active')",
    [organizationId, operator.id, target]);
  await pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
    VALUES($1,'person.suspended','person',$2,$3)`, [operator.id, target, privateReference]);

  async function fresh() {
    const actor = { ...operator, sid: randomUUID(), ttl: 300 }, exp = Math.floor(Date.now() / 1000) + 300;
    const token = await mint(actor, 'accesslobby-web', { exp }); secrets.add(actor.sid); secrets.add(token);
    // Metadata only: actual HTTP positive controls below prove signature and
    // audience acceptance. No authorization is inferred from decoded payloads.
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    assert(payload.exp === exp && Number.isSafeInteger(payload.iat) && payload.exp - payload.iat >= 299 && payload.exp - payload.iat <= 300,
      'Expected a fresh300second fixture bearer');
    return { actor, token };
  }
  async function request(path, auth, method = 'GET', body) {
    return fetch(apiOrigin + path, { method, headers: { authorization: 'Bearer ' + auth.token, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(8000) });
  }
  async function json(path, auth, method = 'GET', body) {
    const response = await request(path, auth, method, body);
    assert(response.status === 200, 'Fresh independent HTTP control failed');
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const value = await response.json(); privateAbsent(value); return value;
  }
  async function snapshot() {
    return { target: (await pool.query('SELECT * FROM persons WHERE id=$1', [target])).rows,
      audit: (await pool.query('SELECT * FROM operator_audit_events WHERE actor_person_id=$1 OR target_id=$2 ORDER BY id', [operator.id, target])).rows,
      receipts: (await pool.query('SELECT receipt_hash FROM peer_session_receipts WHERE person_id=$1 ORDER BY receipt_hash', [target])).rows };
  }
  async function blocked(pid, expected) {
    for (let i = 0; i < 300; i++) {
      const rows = (await pool.query('SELECT pid,query FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rows;
      const found = rows.find(row => expected.test(row.query));
      if (found) return found.pid;
      await new Promise(resolveWait => setTimeout(resolveWait, 10));
    }
    throw new Error('Expected native SQL wait on the exact owned blocker PID');
  }
  async function endedResponse(response) {
    assert(response.status === 401, 'Queued HTTP request retained ended authentication');
    assert(response.headers.get('content-type')?.split(';')[0] === 'application/json', 'Denied HTTP request became a download or document');
    assert(response.headers.get('content-disposition') === null, 'Denied HTTP request supplied a CSV attachment');
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const value = await response.json(); privateAbsent(value);
    assert(value.error === 'session_ended' && !Object.hasOwn(value, 'person') && !Object.hasOwn(value, 'events') && !Object.hasOwn(value, 'csv'),
      'Expected an affirmative current-session HTTP denial');
    const text = JSON.stringify(value);
    assert(!text.includes(target) && !text.includes(privateReference), 'Denied HTTP request disclosed protected fixture records');
  }
  const control = await fresh();
  try {
    await check('production authorization current HTTP control has approved operator capability and changes only its owned ordinary control target', async () => {
      const access = await json('/v1/admin/access', control); assert(access.contract === 'accesslobby.admin.v0.1' && access.capabilities.managePeople === true);
      const changed = await json(`/v1/admin/people/${controlTarget}/status`, control, 'POST', { status: 'suspended', expectedVersion: '0', reference: tag + '-positive-control' });
      assert(changed.changed === true && changed.person.id === controlTarget && changed.person.status === 'suspended');
      assert((await json(`/v1/admin/people/${target}`, control)).person.status === 'active');
    });
    for (const position of ['actor', 'target', 'audit'] ) {
      await check(`production authorization HTTP person-status rejects SID ending while blocked at ${position} without target or audit mutation`, async () => {
        const auth = await fresh(), before = await snapshot(), blocker = await pool.connect(); let pending;
        try {
          await json('/v1/admin/access', auth);
          await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          if (position === 'audit') await blocker.query('LOCK TABLE operator_audit_events IN ACCESS EXCLUSIVE MODE');
          else await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [position === 'actor' ? operator.id : target]);
          pending = request(`/v1/admin/people/${target}/status`, auth, 'POST', { status: 'suspended', expectedVersion: '0', reference: tag + '-denied-' + position })
            .then(response => ({ response }), () => ({ error: true }));
          await blocked(pid, position === 'audit' ? /INSERT\s+INTO\s+operator_audit_events/i : position === 'actor'
            ? /SELECT\s+status,session_not_before\s+FROM\s+persons\s+WHERE\s+id=\$1\s+FOR SHARE/i
            : /FROM\s+persons\s+WHERE\s+id=ANY[\s\S]*FOR UPDATE/i);
          await pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [issuer, auth.actor.sid]);
          await blocker.query('COMMIT');
          const result = await pending; assert(result.response, 'Queued HTTP request did not return its native response');
          await endedResponse(result.response); assert.deepEqual(await snapshot(), before);
          assert((await json('/v1/admin/access', control)).capabilities.managePeople === true); httpFences++;
        } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; }
      });
    }
    const reads = [
      { name: 'private person detail', path: `/v1/admin/people/${target}`, table: 'organization_memberships', expected: /SELECT\s+p\.id,p\.status[\s\S]*organization_count/i },
      { name: 'private audit history', path: '/v1/admin/audit?reference=' + privateReference, table: 'operator_audit_events', expected: /FROM\s+operator_audit_events/i },
      { name: 'private audit CSV', path: '/v1/admin/audit/export?reference=' + privateReference, table: 'operator_audit_events', expected: /FROM\s+operator_audit_events/i },
    ];
    for (const read of reads) {
      await check(`production authorization HTTP ${read.name} refuses SID ending during its actual private SELECT`, async () => {
        const auth = await fresh(), before = await snapshot(), blocker = await pool.connect(); let pending;
        try {
          await json('/v1/admin/access', auth);
          await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          await blocker.query(`LOCK TABLE ${read.table} IN ACCESS EXCLUSIVE MODE`);
          pending = request(read.path, auth).then(response => ({ response }), () => ({ error: true }));
          await blocked(pid, read.expected);
          await pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [issuer, auth.actor.sid]);
          await blocker.query('COMMIT'); const result = await pending;
          assert(result.response, 'Queued private read did not return its native HTTP response'); await endedResponse(result.response);
          assert.deepEqual(await snapshot(), before); assert((await json('/v1/admin/access', control)).capabilities.managePeople === true); httpFences++;
        } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; }
      });
    }
    async function publicRecovery(page, worker = false) {
      const response = await page.goto(origin + '/recovery', { waitUntil: 'domcontentloaded' });
      assert(response?.status() === 200 && new URL(page.url()).pathname === '/recovery', 'Public recovery did not return its own successful document');
      assert.match(response.headers()['cache-control'] ?? '', /no-store/);
      if (worker) assert(response.fromServiceWorker(), 'Recovery did not use the already active product worker');
      await page.getByRole('heading', { name: 'Recovery & help', exact: true }).waitFor({ state: 'visible' });
      await page.getByRole('heading', { name: 'Forgot your password?', exact: true }).waitFor({ state: 'visible' });
      // Each answer opens with the browser's own disclosure, so it also works without page scripts.
      const choice = page.locator('.recovery-choice > summary').filter({ hasText: 'Forgot your password?' });
      await choice.focus(); await choice.press('Enter');
      await page.getByText('Follow the email instructions. An expired or already used link needs a new request.', { exact: true }).waitFor({ state: 'visible' });
      assert(await page.getByRole('link', { name: 'Open sign-in', exact: true }).getAttribute('href') === '/auth/login?intent=switch');
      assert(await page.getByRole('navigation', { name: 'Account navigation', exact: true }).count() === 0);
      const html = await page.content(); privateAbsent(html);
      for (const id of [operator.id, target, controlTarget]) assert(!html.includes(id), 'Public recovery displayed protected identity');
    }
    const signedOut = await contextFor(undefined, { javaScriptEnabled: false, serviceWorkers: 'block' }); contexts.push(signedOut);
    const signedOutPage = await signedOut.newPage(); signedOutPage.setDefaultTimeout(15000); signedOutPage.on('pageerror', () => runtimeErrors++);
    await check('production recovery remains public without scripts and exposes native Help support navigation', async () => {
      await publicRecovery(signedOutPage);
      const support = signedOutPage.getByRole('link', { name: 'Support', exact: true });
      assert(await support.getAttribute('href') === '/help#support');
      await support.focus();
      await Promise.all([signedOutPage.waitForURL(origin + '/help#support', { waitUntil: 'domcontentloaded' }), support.press('Enter')]);
      await signedOutPage.getByRole('heading', { name: 'How can we help?', exact: true }).waitFor({ state: 'visible' });
      const details = signedOutPage.locator('#support'), summary = details.locator('summary');
      // Use the native keyboard disclosure, including without page scripts.
      await summary.focus(); await summary.press('Enter');
      assert.equal(await details.getAttribute('open'), '');
      const recovery = details.getByRole('link', { name: 'Get sign-in help →', exact: true }); await recovery.waitFor({ state: 'visible' });
      await recovery.focus();
      await Promise.all([signedOutPage.waitForURL(origin + '/recovery', { waitUntil: 'domcontentloaded' }), recovery.press('Enter')]);
      await signedOutPage.getByRole('heading', { name: 'Recovery & help', exact: true }).waitFor({ state: 'visible' });
      privateAbsent(await signedOutPage.content());
    });
    const dead = await fresh(); await pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [issuer, dead.actor.sid]);
    const deadContext = await contextFor(dead.token, { javaScriptEnabled: false, serviceWorkers: 'block' }); contexts.push(deadContext);
    const deadCookies = await deadContext.cookies(origin); assert(deadCookies.some(cookie => cookie.name === 'al-session' && cookie.httpOnly), 'Expected an actual encrypted ended-session cookie');
    for (const cookie of deadCookies) secrets.add(cookie.value);
    await check('production recovery renders instructions200 for a real encrypted cookie whose verified SID is ended', async () => {
      await endedResponse(await request('/v1/admin/access', dead));
      const page = await deadContext.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', () => runtimeErrors++); await publicRecovery(page);
    });
    await check('production recovery stays visible under the same real worker with page scripts disabled and no private cache entries', async () => {
      const context = await contextFor(undefined, { serviceWorkers: 'allow' }); contexts.push(context);
      const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', () => runtimeErrors++);
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === new URL('/sw.js', location.origin).href, null, { timeout: 20000 });
      const active = await page.evaluate(async () => { const registration = await navigator.serviceWorker.getRegistration('/');
        return registration?.active?.state === 'activated' && navigator.serviceWorker.controller?.scriptURL === new URL('/sw.js', location.origin).href; });
      assert(active, 'Expected an already active product worker'); await context.addCookies(deadCookies);
      const cdp = await context.newCDPSession(page);
      try {
        await cdp.send('Emulation.setScriptExecutionDisabled', { value: true }); await publicRecovery(page, true);
      } finally { await cdp.send('Emulation.setScriptExecutionDisabled', { value: false }); await cdp.detach(); }
      const cached = await page.evaluate(async () => { const urls = []; for (const name of await caches.keys()) {
        const cache = await caches.open(name); urls.push(...(await cache.keys()).map(request => new URL(request.url).pathname)); } return urls; });
      privateCacheEntries = cached.filter(path => /^\/(?:recovery|account|admin|contexts|organizations|apps|security|identity|invitations|v1|api)(?:\/|$)/.test(path)).length;
      assert(privateCacheEntries === 0, 'Private document or API data entered the active worker cache');
    });
    assert(runtimeErrors === 0, 'New production qualification browser error');
    return { scope: 'isolated PostgreSQL, Nest HTTP and production Next/Chromium; caller synthetic issuer',
      httpCurrentActorFences: httpFences, approvedIndependentControl: true, publicRecoveryWithoutScripts: true, endedCookieRecovery: true,
      sameActiveWorkerRecovery: true, privateCacheEntries, browserRuntimeErrors: runtimeErrors,
      apiOutage: 'NOT RUN', nativeIam: 'NOT RUN', physicalDevices: 'NOT RUN', staging: 'NOT RUN', production: 'NOT RUN' };
  } finally { for (const context of contexts) await context.close(); }
}
