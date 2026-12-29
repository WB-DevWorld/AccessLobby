/** Joined round-five acceptance. All records belong to this helper in the
 * caller's isolated local PostgreSQL/API/production Next/Chromium fixture.
 * Synthetic local authentication is never evidence of live IAM or staging. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runRound5ReceiptSmoke } from './operator-round5-receipts-smoke.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { manageOperatorRole } = await import(pathToFileURL(resolve(root, 'apps/api/dist/manage-operator.js')).href);
const post = body => ({ method: 'POST', body: JSON.stringify(body) });

export async function runOperatorRound5Smoke({ browser, pool, issuer, apiOrigin, origin, mint, mintExpiredToken, contextFor, check, noPrivateValues }) {
  for (const endpoint of [issuer, apiOrigin, origin]) assert(['127.0.0.1', 'localhost'].includes(new URL(endpoint).hostname), 'Round-five fixture must be loopback');
  const secrets = new Set(), contexts = [], pages = [];
  let runtimeErrors = 0;
  const tag = 'r5-' + randomBytes(5).toString('hex');
  const prefix = randomBytes(4).toString('hex');
  const actors = Object.fromEntries(['owner', 'foreign', 'reader', 'suspended'].map(name => [name, {
    id: randomUUID(), subject: 'private-round5-subject-' + randomUUID(), sid: 'private-round5-sid-' + randomUUID(),
  }]));
  function privateAbsent(value) {
    noPrivateValues(value);
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert(!text.includes(secret), 'Private round-five authentication value reached output');
    assert(!/"(?:subject|sid|receipt|receiptHash|accessToken|idToken)"\s*:/.test(text), 'Private field reached round-five response');
  }
  for (const [name, actor] of Object.entries(actors)) {
    secrets.add(actor.subject); secrets.add(actor.sid);
    await pool.query('INSERT INTO persons(id,status) VALUES($1,$2)', [actor.id, name === 'suspended' ? 'suspended' : 'active']);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, actor.subject, actor.id]);
  }
  await manageOperatorRole(pool, actors.reader.id, 'grant', 'support_reader', tag + '-reader');
  const tokens = Object.fromEntries(await Promise.all(Object.entries(actors).map(async ([name, actor]) => {
    const token = await mint(actor); secrets.add(token); return [name, token];
  })));
  const peerToken = await mint(actors.reader, 'console-peer'); secrets.add(peerToken);
  const expiredToken = typeof mintExpiredToken === 'function' ? await mintExpiredToken(actors.reader, 'accesslobby-web') :
    await mint(actors.reader, 'accesslobby-web', { exp: Math.floor(Date.now() / 1000) - 60 });
  secrets.add(expiredToken);
  async function response(path, token, init = {}) {
    return fetch(apiOrigin + path, { ...init, headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers,
    }, signal: AbortSignal.timeout(6000) });
  }
  async function json(path, token = tokens.reader, status = 200, init = {}) {
    const result = await response(path, token, init);
    assert.equal(result.status, status, 'Unexpected round-five API status for ' + path);
    assert.match(result.headers.get('cache-control') ?? '', /no-store/);
    const body = await result.json(); privateAbsent(body); return body;
  }
  async function pageFor(name, options = {}) {
    const context = await contextFor(tokens[name], options); contexts.push(context);
    const page = await context.newPage(); pages.push(page); page.setDefaultTimeout(15000);
    page.on('pageerror', () => { runtimeErrors++; }); return { context, page };
  }
  const { context: readerContext, page: readerPage } = await pageFor('reader', { serviceWorkers: 'allow' });
  const { context: ownerContext, page: ownerPage } = await pageFor('owner');
  const { context: foreignContext, page: foreignPage } = await pageFor('foreign');
  async function document(page, path, heading) {
    const result = await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    assert.match(result.headers()['cache-control'] ?? '', /no-store/);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
    privateAbsent(await page.content()); return result;
  }
  async function nativeConfirm(page, button, destination) {
    const navigation = page.waitForURL(destination);
    await button.click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Confirm this change' });
    if (await dialog.count()) { await dialog.waitFor({ state: 'visible' }); await dialog.getByRole('button', { name: 'Confirm change', exact: true }).click(); }
    await navigation;
  }
  async function fixtureApplication(name, status = 'requested', owner = actors.owner, admission = 'grant_required', visibility = 'hidden') {
    const created = await json('/v1/applications', tokens[owner === actors.foreign ? 'foreign' : 'owner'], 201, post({ name, clientId: tag + '-' + randomUUID(),
      platform: 'web', redirectUri: 'https://' + tag + '.example.test/callback', logoutUri: 'https://' + tag + '.example.test/', visibility, admission }));
    if (status === 'active' || status === 'suspended') await pool.query(`UPDATE applications SET status=$2,trust_class='first_party',
      activated_at=clock_timestamp(),origin_verified_at=clock_timestamp(),origin_verified_host=$3,review_reference=$4 WHERE id=$1`,
    [created.id, status, created.originVerificationHost, tag + '-synthetic-active']);
    else if (status === 'cancelled') await pool.query("UPDATE applications SET status='cancelled' WHERE id=$1", [created.id]);
    return { ...created, name, status };
  }
  const organizationId = randomUUID(), foreignOrganizationId = randomUUID();
  await pool.query('INSERT INTO organizations(id,name,created_by) VALUES($1,$2,$3),($4,$5,$6)',
    [organizationId, tag + ' organization', actors.owner.id, foreignOrganizationId, tag + ' foreign organization', actors.foreign.id]);
  await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active'),($3,$4,'owner','active')",
    [organizationId, actors.owner.id, foreignOrganizationId, actors.foreign.id]);
  const rosterIds = [];
  for (let i = 0; i < 28; i++) {
    const id = prefix + '-0000-4000-8000-' + i.toString(16).padStart(12, '0'); rosterIds.push(id);
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status,ended_at) VALUES($1,$2,'member','removed',clock_timestamp())", [organizationId, id]);
  }
  const activeApp = await fixtureApplication(tag + ' active', 'active');
  const requestedApp = await fixtureApplication(tag + ' requested');
  const suspendedApp = await fixtureApplication(tag + ' suspended', 'suspended');
  const cancelledApp = await fixtureApplication(tag + ' cancelled', 'cancelled');
  const foreignApp = await fixtureApplication(tag + ' foreign', 'active', actors.foreign);
  const scope = { syntheticIssuer: true, liveIam: 'NOT RUN', staging: 'NOT RUN', production: 'NOT RUN',
    directoryFilters: false, readiness: false, personRelationships: false, invitationLinks: false, ownApplicationAccess: false,
    operatorDirectory: false, rosterFilters: false, ownerGrantCsv: false, browserRuntimeErrors: 0, privateCacheEntries: 0 };

  try {
    await check('round5 real directory status predicates reject structured queries and expose only matching current records', async () => {
      const people = await json(`/v1/admin/people?q=${prefix}&status=active`);
      assert.equal(people.people.length, 25); assert(people.nextCursor); assert(people.people.every(row => row.status === 'active' && row.id.startsWith(prefix)));
      const tail = await json(`/v1/admin/people?q=${prefix}&status=active&after=${people.nextCursor}`);
      assert.equal(tail.people.length, 3); assert.equal(tail.nextCursor, null);
      assert.equal(new Set([...people.people, ...tail.people].map(row => row.id)).size, 28);
      assert.equal((await json(`/v1/admin/people?q=${prefix}&status=suspended`)).people.length, 0);
      for (const [kind, values] of [['people', ['active', 'suspended']], ['organizations', ['active', 'suspended']], ['applications', ['requested', 'active', 'suspended', 'cancelled']]]) {
        for (const status of values) {
          const query = kind === 'people' ? actors.suspended.id : kind === 'organizations' ? tag : tag;
          const result = await json(`/v1/admin/${kind}?q=${query}&status=${status}`);
          assert(result[kind].every(row => row.status === status));
        }
        for (const query of ['status=unknown', 'status=active&status=suspended', 'status[x]=active', 'unexpected=active']) await json(`/v1/admin/${kind}?${query}`, tokens.reader, 400);
        await json(`/v1/admin/${kind}?status=active`, tokens.owner, 403);
        await json(`/v1/admin/${kind}?status=active`, peerToken, 403);
        await json(`/v1/admin/${kind}?status=active`, expiredToken, 401);
      }
      scope.directoryFilters = true;
    });

    await check('round5 production directory native GET retains selected status through paging under the real worker', async () => {
      await readerPage.goto(origin, { waitUntil: 'domcontentloaded' });
      await readerPage.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === new URL('/sw.js', location.origin).href, null, { timeout: 20000 });
      const entry = await document(readerPage, '/admin/people', 'People'); assert(entry.fromServiceWorker());
      const form = readerPage.getByRole('search'); assert.equal(await form.getAttribute('method'), 'get');
      await readerPage.getByLabel('Name, or start of the AccessLobby ID', { exact: true }).fill(prefix);
      await readerPage.getByLabel('Status', { exact: true }).selectOption('active');
      const navigation = readerPage.waitForURL(url => url.pathname === '/admin/people' && url.searchParams.get('q') === prefix && url.searchParams.get('status') === 'active');
      await readerPage.getByRole('button', { name: 'Apply filters', exact: true }).click(); await navigation;
      const table = readerPage.getByRole('region', { name: 'People results', exact: true }).getByRole('table');
      assert.equal(await table.locator('tbody tr').count(), 25);
      const next = readerPage.getByRole('link', { name: 'Next page', exact: true }); const nextUrl = new URL(await next.getAttribute('href'), origin);
      assert.equal(nextUrl.searchParams.get('q'), prefix); assert.equal(nextUrl.searchParams.get('status'), 'active');
      const nextNavigation = readerPage.waitForURL(nextUrl.href); await next.click(); await nextNavigation;
      await table.locator('tbody tr').nth(3).waitFor({ state: 'detached' }); assert.equal(await table.locator('tbody tr').count(), 3);
      const first = new URL(await readerPage.getByRole('link', { name: 'First page', exact: true }).getAttribute('href'), origin);
      assert.equal(first.searchParams.get('status'), 'active'); assert.equal(first.searchParams.has('after'), false);
      privateAbsent(await readerPage.content());
    });

    await check('round5 application readiness is a read-only stored prerequisite snapshot with current operator authorization', async () => {
      const before = await pool.query('SELECT count(*)::int AS jobs FROM application_activation_jobs');
      const detail = await json(`/v1/admin/applications/${requestedApp.id}/readiness`);
      assert.equal(detail.contract, 'accesslobby.application-readiness.v0.1'); assert.equal(detail.application.id, requestedApp.id);
      assert.equal(detail.prerequisites.ownerActive, true); assert.equal(detail.prerequisites.recordedChecksMet, false);
      assert.equal(detail.prerequisites.review, null); assert.equal(detail.latestJob, null);
      await json(`/v1/admin/applications/${requestedApp.id}/readiness`, tokens.owner, 403);
      await json(`/v1/admin/applications/${requestedApp.id}/readiness`, peerToken, 403);
      await json(`/v1/admin/applications/${randomUUID()}/readiness`, tokens.reader, 404);
      await document(readerPage, `/admin/applications/${requestedApp.id}/readiness`, requestedApp.name + ' readiness');
      await readerPage.getByRole('heading', { name: 'Recorded prerequisites', exact: true }).waitFor({ state: 'visible' });
      assert.equal(await readerPage.locator('form[method="post"]').count(), 0, 'Readiness GET must offer no command');
      const after = await pool.query('SELECT count(*)::int AS jobs FROM application_activation_jobs'); assert.equal(after.rows[0].jobs, before.rows[0].jobs);
      scope.readiness = true;
    });

    await check('round5 person investigations page own target relationships with bounded exact roles and no private IAM fields', async () => {
      const memberships = await json(`/v1/admin/people/${actors.owner.id}/relationships/memberships`);
      assert.equal(memberships.personId, actors.owner.id); assert.equal(memberships.memberships.length, 1);
      assert.equal(memberships.memberships[0].organizationId, organizationId); assert.equal(memberships.memberships[0].role, 'owner');
      assert(!JSON.stringify(memberships).includes(foreignOrganizationId));
      const applications = await json(`/v1/admin/people/${actors.owner.id}/relationships/applications`);
      assert.equal(applications.applications.length, 4); assert(!applications.applications.some(row => row.id === foreignApp.id));
      for (const section of ['memberships', 'applications']) {
        await json(`/v1/admin/people/${actors.owner.id}/relationships/${section}`, tokens.owner, 403);
        await json(`/v1/admin/people/${actors.owner.id}/relationships/${section}?personId=${actors.foreign.id}`, tokens.reader, 400);
        await json(`/v1/admin/people/${actors.owner.id}/relationships/${section}?after=bad`, tokens.reader, 400);
        await json(`/v1/admin/people/${randomUUID()}/relationships/${section}`, tokens.reader, 404);
      }
      await document(readerPage, `/admin/people/${actors.owner.id}/relationships`, 'Person relationships');
      const organizationLink = readerPage.getByRole('link', { name: tag + ' organization', exact: true });
      assert.equal(await organizationLink.getAttribute('href'), `/admin/organizations/${organizationId}`);
      await readerPage.getByRole('link', { name: 'Applications owned', exact: true }).click();
      await readerPage.waitForURL(url => url.pathname.endsWith('/relationships') && url.searchParams.get('section') === 'applications');
      await readerPage.getByText(activeApp.name, { exact: true }).waitFor({ state: 'visible' });
      privateAbsent(await readerPage.content()); scope.personRelationships = true;
    });

    await check('round5 organization roster combines exact role/status/ID predicates and preserves them through native paging', async () => {
      const query = new URLSearchParams({ membershipStatus: 'removed', role: 'member', personIdPrefix: prefix });
      const first = await json(`/v1/admin/organizations/${organizationId}/members?${query}`);
      assert.equal(first.members.length, 25); assert(first.nextCursor);
      assert(first.members.every(row => row.membershipStatus === 'removed' && row.role === 'member' && row.personId.startsWith(prefix)));
      const tail = await json(`/v1/admin/organizations/${organizationId}/members?${query}&after=${first.nextCursor}`);
      assert.equal(tail.members.length, 3); assert.equal(tail.nextCursor, null);
      assert.equal((await json(`/v1/admin/organizations/${foreignOrganizationId}/members?${query}`)).members.length, 0);
      for (const bad of ['role=admin', 'membershipStatus=unknown', 'personIdPrefix=abc', 'role=member&role=owner', 'role[x]=member']) await json(`/v1/admin/organizations/${organizationId}/members?${bad}`, tokens.reader, 400);
      await document(readerPage, `/admin/organizations/${organizationId}`, 'Organization record');
      await readerPage.locator('details > summary').filter({ hasText: /^Filters$/ }).click();
      await readerPage.getByLabel('Membership status', { exact: true }).selectOption('removed');
      await readerPage.getByLabel('Role', { exact: true }).selectOption('member');
      await readerPage.getByLabel('Person ID starts with', { exact: true }).fill(prefix);
      const navigation = readerPage.waitForURL(url => url.searchParams.get('membershipStatus') === 'removed' && url.searchParams.get('role') === 'member');
      await readerPage.getByRole('button', { name: 'Apply filters', exact: true }).click(); await navigation;
      const next = readerPage.getByRole('link', { name: 'Next page', exact: true }); const href = new URL(await next.getAttribute('href'), origin);
      for (const [key, value] of query) assert.equal(href.searchParams.get(key), value);
      const paged = readerPage.waitForURL(href.href); await next.click(); await paged;
      const table = readerPage.getByRole('region', { name: 'Members', exact: true }).getByRole('table');
      await table.locator('tbody tr').nth(3).waitFor({ state: 'detached' }); assert.equal(await table.locator('tbody tr').count(), 3);
      privateAbsent(await readerPage.content()); scope.rosterFilters = true;
    });

    // Remaining self-service and operator directory checks are below so their
    // fixture mutations cannot change the directory/paging expectations above.
    await runSelfServiceChecks();
    await runOperatorDirectoryChecks();

    await check('NAM-002 the console finds, shows and exports a person by the name on their account', async () => {
      await pool.query("INSERT INTO person_names(person_id,name) VALUES($1,'Ama Mensah-Boateng'),($2,'Kofi Owusu')", [actors.reader.id, actors.owner.id]);
      const found = await json('/v1/admin/people?q=mensah'); assert.deepEqual(found.people.map(row => row.id), [actors.reader.id]);
      assert.deepEqual(found.personNames, [{ personId: actors.reader.id, name: 'Ama Mensah-Boateng' }]);
      await json('/v1/admin/people?q=mensah', tokens.owner, 403);
      for (const [name, path, title] of [['people', '/admin/people', 'People'], ['operators', '/admin/operators', 'Operator access'], ['audit', `/admin/audit?targetId=${actors.reader.id}`, 'Operator history'], ['person', `/admin/people/${actors.owner.id}`, 'Person record']]) {
        await readerPage.goto(origin + path); await readerPage.getByText(name === 'person' ? 'Kofi Owusu' : 'Ama Mensah-Boateng', { exact: true }).filter({ visible: true }).first().waitFor();
        for (const width of [390, 1280]) {
          await readerPage.setViewportSize({ width, height: 900 });
          assert(await readerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${title} is wider than the screen`);
          await readerPage.screenshot({ path: `artifacts/operator-console/names-${name}-${width}.png`, fullPage: true });
        }
      }
    });

    await check('round5 role revocation and expired authentication deny every new operator read and leave private caches empty', async () => {
      await manageOperatorRole(pool, actors.reader.id, 'revoke', 'support_reader', tag + '-revoke');
      const paths = ['/v1/admin/people?status=active', '/v1/admin/organizations?status=active', '/v1/admin/applications?status=requested',
        `/v1/admin/applications/${requestedApp.id}/readiness`, `/v1/admin/people/${actors.owner.id}/relationships/memberships`,
        `/v1/admin/organizations/${organizationId}/members?role=member`, '/v1/admin/operators'];
      for (const path of paths) { await json(path, tokens.reader, 403); await json(path, expiredToken, 401); }
      await document(readerPage, `/admin/applications/${requestedApp.id}/readiness`, 'Operator access required');
      assert.equal(await readerPage.getByRole('region', { name: 'Recorded prerequisites', exact: true }).count(), 0);
      const cached = await readerPage.evaluate(async () => {
        const paths = [];
        for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
        return paths;
      });
      assert(cached.length >= 3); assert(cached.every(path => path === '/offline.html' || path.startsWith('/icons/') || path.startsWith('/_next/static/')));
      assert.equal(runtimeErrors, 0); scope.browserRuntimeErrors = runtimeErrors;
    });
    scope.receipts = await runRound5ReceiptSmoke({ browser, check, noPrivateValues });
    return scope;
  } finally {
    for (const page of pages) await page.close().catch(() => {});
    // Context cleanup remains with contextFor's caller, as in round four.
  }

  async function runSelfServiceChecks() {
    const invitationId = randomUUID(), expiredId = randomUUID(), foreignId = randomUUID(), lostAuthorityId = randomUUID();
    for (const [id, person, expired] of [[invitationId, actors.foreign.id, false], [expiredId, actors.foreign.id, true], [foreignId, actors.reader.id, false],
      // The owner of the first organization is not a member of the foreign one, so this invitation lacks inviter authority.
      [lostAuthorityId, actors.reader.id, false]]) {
      const org = id === expiredId || id === lostAuthorityId ? foreignOrganizationId : organizationId;
      await pool.query("INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at) VALUES($1,$2,$3,$4,'member','pending',clock_timestamp()+$5::interval)",
        [id, org, person, actors.owner.id, expired ? '-1 minute' : '1 hour']);
    }
    await check('round5 invitation links read only the intended person and GET never accepts, with expired and foreign links fenced', async () => {
      const detail = await json(`/v1/invitations/${invitationId}`, tokens.foreign);
      assert.equal(detail.contract, 'accesslobby.invitation-link.v0.1'); assert.equal(detail.invitation.status, 'pending'); assert.equal(detail.canRespond, true);
      await json(`/v1/invitations/${invitationId}`, tokens.owner, 404); await json(`/v1/invitations/${foreignId}`, tokens.foreign, 404);
      const expired = await json(`/v1/invitations/${expiredId}`, tokens.foreign); assert.equal(expired.invitation.status, 'expired'); assert.equal(expired.canRespond, false);
      await document(foreignPage, `/invitations/${invitationId}`, 'Organization invitation');
      const pending = await pool.query('SELECT status FROM organization_invitations WHERE id=$1', [invitationId]); assert.equal(pending.rows[0].status, 'pending');
      const csrf = await foreignContext.request.post(origin + `/invitations/${invitationId}/action`, { maxRedirects: 0, headers: { origin: 'https://unrelated.example.test' },
        form: { intent: 'respond-invitation', decision: 'accept', confirmResponse: 'yes' } });
      assert.equal(csrf.status(), 403); assert.match(csrf.headers()['cache-control'] ?? '', /no-store/);
      assert.equal((await pool.query('SELECT status FROM organization_invitations WHERE id=$1', [invitationId])).rows[0].status, 'pending');
      await foreignPage.getByLabel('I confirm my response to this organization invitation.', { exact: true }).check();
      await nativeConfirm(foreignPage, foreignPage.getByRole('button', { name: 'Accept invitation', exact: true }), url => !url.searchParams.has('error') && (url.pathname === '/contexts' || url.searchParams.has('notice')));
      assert.equal((await pool.query('SELECT status FROM organization_invitations WHERE id=$1', [invitationId])).rows[0].status, 'accepted');
      await json(`/v1/invitations/${invitationId}/respond`, tokens.foreign, 404, post({ decision: 'accept' }));
      await json(`/v1/invitations/${expiredId}/respond`, tokens.foreign, 404, post({ decision: 'accept' }));
      privateAbsent(await foreignPage.content()); scope.invitationLinks = true;
    });
    await check('round5 invitation without current inviter authority explains itself under the enforced nonce CSP and cannot be accepted', async () => {
      const text = 'This invitation is no longer valid. Ask a current owner or administrator to invite you again.';
      const lost = await json(`/v1/invitations/${lostAuthorityId}`, tokens.reader);
      assert.equal(lost.invitation.status, 'unavailable'); assert.equal(lost.invitation.unavailableReason, 'inviter_authority'); assert.equal(lost.canRespond, false);
      const violations = [], onConsole = message => { if (/content security policy/i.test(message.text())) violations.push(message.type()); };
      readerPage.on('console', onConsole);
      try {
        const rendered = await document(readerPage, `/invitations/${lostAuthorityId}`, 'Organization invitation');
        const policy = rendered.headers()['content-security-policy'] ?? '';
        assert.match(policy, /script-src[^;]*'nonce-[A-Za-z0-9+/=]+'/); assert.doesNotMatch(policy, /script-src[^;]*'unsafe-inline'/);
        await readerPage.getByText(text, { exact: true }).waitFor({ state: 'visible' });
        assert.equal(await readerPage.getByRole('button', { name: 'Accept invitation', exact: true }).count(), 0);
      } finally { readerPage.off('console', onConsole); }
      assert.deepEqual(violations, []);
      await json(`/v1/invitations/${lostAuthorityId}/respond`, tokens.reader, 404, post({ decision: 'accept' }));
      assert.equal((await pool.query('SELECT status FROM organization_invitations WHERE id=$1', [lostAuthorityId])).rows[0].status, 'pending');
      scope.inviterAuthorityMessage = true;
    });

    await json(`/v1/applications/${activeApp.id}/grants`, tokens.owner, 201, post({ personId: actors.foreign.id }));
    await json(`/v1/applications/${suspendedApp.id}/grants`, tokens.owner, 409, post({ personId: actors.foreign.id }));
    await pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by,expires_at) VALUES($1,$2,'active',$3,clock_timestamp()-interval '1 minute')", [suspendedApp.id, actors.foreign.id, actors.owner.id]);
    await pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by,revoked_at) VALUES($1,$2,'revoked',$3,clock_timestamp())", [cancelledApp.id, actors.foreign.id, actors.owner.id]);
    await check('round5 my app access includes only own explicit relations and derives current admission without denied launch links', async () => {
      const result = await json('/v1/account/application-access', tokens.foreign);
      assert.equal(result.contract, 'accesslobby.account-application-access.v0.1'); assert.equal(result.grants.length, 3);
      const granted = result.grants.find(row => row.application.id === activeApp.id); assert(granted); assert.equal(granted.admitted, true); assert.equal(granted.reason, 'grant_active');
      const unavailable = result.grants.filter(row => row.application.id !== activeApp.id);
      assert(unavailable.every(row => row.admitted === false && !Object.hasOwn(row, 'launchUrl')));
      assert.equal((await json('/v1/account/application-access', tokens.owner)).grants.length, 0);
      await json(`/v1/account/application-access?personId=${actors.foreign.id}`, tokens.owner, 400);
      await json('/v1/account/application-access?after=bad', tokens.foreign, 400);
      await document(foreignPage, '/apps/access', 'My app access');
      await foreignPage.getByText(activeApp.name, { exact: true }).waitFor({ state: 'visible' }); privateAbsent(await foreignPage.content());
      await json(`/v1/applications/${activeApp.id}/grants/${actors.foreign.id}`, tokens.owner, 200, { method: 'DELETE' });
      const revoked = (await json('/v1/account/application-access', tokens.foreign)).grants.find(row => row.application.id === activeApp.id);
      assert.equal(revoked.grant.status, 'revoked'); assert.equal(revoked.admitted, false); assert.equal(revoked.reason, 'grant_revoked'); assert(!Object.hasOwn(revoked, 'launchUrl'));
      scope.ownApplicationAccess = true;
    });

    await check('round5 owner grants CSV downloads natively with fixed private headers and denies foreign owners and operators', async () => {
      const path = `/v1/applications/${activeApp.id}/grants/export`;
      for (const token of [tokens.foreign, tokens.reader]) {
        const denied = await response(path, token); assert.equal(denied.status, 404); assert.match(denied.headers.get('cache-control') ?? '', /no-store/);
      }
      const actual = await response(path, tokens.owner); assert.equal(actual.status, 200);
      assert.match(actual.headers.get('content-type') ?? '', /^text\/csv/); assert.match(actual.headers.get('cache-control') ?? '', /no-store/);
      assert.equal(actual.headers.get('x-content-type-options'), 'nosniff'); assert.match(actual.headers.get('content-disposition') ?? '', /filename="?app-entry-grants\.csv/);
      assert.equal(actual.headers.get('x-accesslobby-export-count'), '1'); assert.equal(actual.headers.get('x-accesslobby-export-truncated'), 'false');
      const csv = await actual.text(); assert(csv.includes(actors.foreign.id)); assert(!csv.includes(actors.reader.id)); privateAbsent(csv);
      await document(ownerPage, `/apps/manage/${activeApp.id}/grants`, 'App entry grants');
      const downloadPromise = ownerPage.waitForEvent('download');
      await ownerPage.getByRole('link', { name: 'Download grants CSV', exact: true }).click();
      const download = await downloadPromise; assert.equal(download.suggestedFilename(), 'app-entry-grants.csv');
      const stream = await download.createReadStream(); assert(stream); const chunks = []; let bytes = 0;
      for await (const chunk of stream) { bytes += chunk.length; assert(bytes <= 1024 * 1024); chunks.push(chunk); }
      assert.equal(Buffer.concat(chunks).toString('utf8'), csv);
      assert(csv.startsWith('"personId","personStatus","grantStatus","effectiveStatus","grantedAt","grantedByPersonId","expiresAt","revokedAt","entryAllowed","name"\r\n'));
      // The export deliberately has no free-text cells. Exercise the real row
      // cap with1001 extra valid isolated assignments rather than claiming a
      // truncation pass from an artificial HTTP fixture.
      await pool.query(`WITH added AS (INSERT INTO persons(id,status) SELECT gen_random_uuid(),'active' FROM generate_series(1,1001) RETURNING id)
        INSERT INTO application_grants(application_id,person_id,status,granted_by)
        SELECT $1,id,'active',$2 FROM added`, [activeApp.id, actors.owner.id]);
      const bounded = await response(path, tokens.owner); assert.equal(bounded.status, 200);
      assert.equal(bounded.headers.get('x-accesslobby-export-count'), '1000'); assert.equal(bounded.headers.get('x-accesslobby-export-truncated'), 'true');
      const truncated = await bounded.text(); assert(Buffer.byteLength(truncated) <= 1024 * 1024); assert.equal(truncated.trimEnd().split('\r\n').length, 1001);
      const lines = truncated.trimEnd().split('\r\n').slice(1), ids = lines.map(line => /^"([a-f0-9-]{36})",/.exec(line)?.[1]);
      assert(ids.every(Boolean)); assert.deepEqual(ids, [...ids].sort());
      assert(lines.every(line => line.split(',').every(cell => !/^"[=+@\t\r]/.test(cell))));
      privateAbsent(truncated); scope.ownerGrantCsv = true; scope.ownerGrantCsvTruncation = true;
    });
  }

  async function runOperatorDirectoryChecks() {
    await check('round5 operator directory is bounded current role metadata and cannot grant authority', async () => {
      // Dedicated grants create an exact25/3 page split without depending on
      // grants belonging to the retained smoke's actors.
      for (const id of rosterIds) await manageOperatorRole(pool, id, 'grant', 'support_reader', tag + '-directory');
      const result = await json(`/v1/admin/operators?q=${prefix}&role=support_reader&state=active`);
      assert.equal(result.contract, 'accesslobby.operator-directory.v0.1'); assert.equal(result.operators.length, 25); assert(result.nextCursor);
      assert(result.operators.every(row => row.personId.startsWith(prefix) && row.grants.length === 1 && row.grants[0].role === 'support_reader' && row.grants[0].effective));
      const tail = await json(`/v1/admin/operators?q=${prefix}&role=support_reader&state=active&after=${result.nextCursor}`);
      assert.equal(tail.operators.length, 3); assert.equal(tail.nextCursor, null);
      await manageOperatorRole(pool, rosterIds[0], 'revoke', 'support_reader', tag + '-directory-revoke');
      const revoked = await json(`/v1/admin/operators?q=${prefix}&role=support_reader&state=revoked`);
      assert.equal(revoked.operators.length, 1); assert.equal(revoked.operators[0].personId, rosterIds[0]); assert.equal(revoked.operators[0].grants[0].effective, false);
      await json('/v1/admin/operators', tokens.owner, 403); await json('/v1/admin/operators', peerToken, 403);
      for (const bad of ['unexpected=1', 'role=admin', 'state=unknown', 'state=active&state=all', 'q=a', 'after=invalid']) await json(`/v1/admin/operators?${bad}`, tokens.reader, 400);
      await document(readerPage, '/admin/operators', 'Operator access');
      await readerPage.getByLabel('Name, or start of the AccessLobby ID', { exact: true }).fill(prefix);
      await readerPage.getByLabel('Role', { exact: true }).selectOption('support_reader');
      await readerPage.getByLabel('Grant status', { exact: true }).selectOption('active');
      const navigation = readerPage.waitForURL(url => url.pathname === '/admin/operators' && url.searchParams.get('q') === prefix && url.searchParams.get('role') === 'support_reader');
      await readerPage.getByRole('button', { name: 'Filter', exact: true }).click(); await navigation;
      const href = new URL(await readerPage.getByRole('link', { name: 'Next page', exact: true }).getAttribute('href'), origin);
      assert.equal(href.searchParams.get('q'), prefix); assert.equal(href.searchParams.get('role'), 'support_reader'); assert.equal(href.searchParams.get('state'), 'active');
      assert.equal(await readerPage.locator('form[method="post"]').count(), 0); privateAbsent(await readerPage.content());
      scope.operatorDirectory = true;
    });
  }
}
