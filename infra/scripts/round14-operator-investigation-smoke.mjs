/** Real PostgreSQL/API/production Next/browser coverage in the caller's owned
 * loopback schema. Stored history/job fixtures prove reads, never IAM activity,
 * approval validity, worker execution, staging or production acceptance. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { manageOperatorRole } = await import(pathToFileURL(resolve(root, 'apps/api/dist/manage-operator.js')).href);

export async function runRound14OperatorInvestigationSmoke({ pool, issuer, apiOrigin, origin, mint, contextFor, check, noPrivateValues }) {
  for (const endpoint of [issuer, apiOrigin, origin]) assert(['127.0.0.1', 'localhost'].includes(new URL(endpoint).hostname));
  const tag = 'round14-investigation-' + randomBytes(5).toString('hex'), secrets = new Set(), contexts = [];
  const actors = Object.fromEntries(['reader', 'owner'].map(name => [name, { id: randomUUID(), subject: randomUUID(), sid: randomUUID() }]));
  const tokens = {}, pageErrors = [];
  const privateAbsent = value => {
    noPrivateValues(value);
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert(!text.includes(secret), 'Private investigation fixture value reached output');
  };
  async function json(path, name = 'reader', status = 200, body) {
    const response = await fetch(apiOrigin + path, { method: body ? 'POST' : 'GET', headers: {
      authorization: 'Bearer ' + tokens[name], ...(body ? { 'content-type': 'application/json' } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, status, 'Unexpected investigation API status');
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const value = await response.json(); privateAbsent(value); return value;
  }
  const queryPath = (path, query) => path + '?' + new URLSearchParams(query);
  const historyPath = query => queryPath('/admin/audit', query);
  const queuePath = query => queryPath('/admin/activations', query);
  function assertScope(url, expected) {
    assert.equal(url.origin, origin);
    assert.deepEqual(Object.fromEntries(url.searchParams), expected);
  }
  try {
    for (const [name, actor] of Object.entries(actors)) {
      secrets.add(actor.subject); secrets.add(actor.sid);
      await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor.id]);
      await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, actor.subject, actor.id]);
      tokens[name] = await mint(actor); secrets.add(tokens[name]);
    }
    await manageOperatorRole(pool, actors.reader.id, 'grant', 'support_reader', tag + '-reader');
    const access = await json('/v1/admin/access');
    assert.equal(access.capabilities.activateApplications, false);
    await json('/v1/admin/activation-jobs', 'owner', 403);
    const apps = [];
    for (const suffix of ['a', 'b']) apps.push(await json('/v1/applications', 'owner', 201, {
      name: tag + ' queue ' + suffix, clientId: tag + '-' + suffix,
      platform: 'web', redirectUri: 'https://round14-investigation.example.test/callback',
      logoutUri: 'https://round14-investigation.example.test/', visibility: 'hidden', admission: 'grant_required',
    }));
    const [appA, appB] = apps, collision = appA.id;
    // A UUID is valid independently in these three distinct record namespaces.
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [collision]);
    const leaseCanary = randomUUID(); secrets.add(leaseCanary);
    const jobs = [];
    async function storedJob(applicationId, status, index, id = randomUUID()) {
      const hash = index.toString(16).padStart(64, '0'), reference = tag + '-stored-review-' + index;
      // Explicit historical read fixtures; these are not current approval or
      // enqueue proofs and no worker/retry operation is invoked by this helper.
      const review = await pool.query(`INSERT INTO application_reviews(application_id,reviewer_person_id,decision,reference,
        configuration_hash,reviewer_grant_version,reviewer_person_version) VALUES($1,$2,'approved',$3,$4,1,0) RETURNING id`,
      [applicationId, actors.owner.id, reference, hash]);
      await pool.query(`INSERT INTO application_activation_jobs(id,application_id,review_id,configuration_hash,review_reference,requested_by,
        requester_grant_version,requester_person_version,reviewer_grant_version,reviewer_person_version,owner_person_version,
        status,attempt,last_error,retryable,lease_token,lease_expires_at)
        VALUES($1,$2,$3,$4,$5,$6,1,0,1,0,0,$7,$8,$9,$10,$11,$12)`,
      [id, applicationId, review.rows[0].id, hash, reference, actors.owner.id, status, index === 31 ? 5 : status === 'queued' ? 0 : 1,
        status === 'failed' ? 'activation_dns_unavailable' : null, status === 'failed',
        status === 'running' ? leaseCanary : null, status === 'running' ? new Date(Date.now() + 600000) : null]);
      jobs.push({ id, applicationId, status });
    }
    for (let i = 0; i < 32; i++) await storedJob(appA.id, 'failed', i, i === 0 ? collision : randomUUID());
    await storedJob(appA.id, 'queued', 32); await storedJob(appA.id, 'succeeded', 33);
    await storedJob(appB.id, 'failed', 34); await storedJob(appB.id, 'running', 35);
    const auditRows = [
      ['person.suspended', 'person', collision, tag + '-history-person'],
      ['application.suspended', 'application', collision, tag + '-history-application'],
      ['application.activation_job.failed', 'activation_job', collision, tag + '-history-job'],
      ['application.future_signal', 'future_record', collision, tag + '-history-unknown'],
      ['unrecognized-action', 'person', 'not-a-record', tag + '-history-invalid'],
    ];
    for (const row of auditRows) await pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES($1,$2,$3,$4,$5)`, [actors.owner.id, ...row]);
    const before = (await pool.query('SELECT id,status,attempt FROM application_activation_jobs WHERE application_id=ANY($1::uuid[]) ORDER BY id', [apps.map(app => app.id)])).rows;
    const context = await contextFor(tokens.reader, { javaScriptEnabled: false, serviceWorkers: 'block' }); contexts.push(context);
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    page.on('pageerror', () => pageErrors.push('PageError'));
    let browserMutations = 0;
    page.on('request', request => { if (new URL(request.url()).origin === origin && !['GET', 'HEAD'].includes(request.method())) browserMutations++; });
    async function visit(path, heading) {
      const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
      assert.match(response.headers()['cache-control'] ?? '', /no-store/);
      await page.getByRole('heading', { name: heading, exact: true }).waitFor(); privateAbsent(await page.content());
    }
    async function follow(link, predicate) { await Promise.all([page.waitForURL(predicate), link.click()]); privateAbsent(await page.content()); }
    const history = () => page.getByRole('region', { name: 'Operator history results', exact: true });
    const auditRow = reference => history().locator('tbody tr').filter({ has: page.getByText(reference, { exact: true }) });
    const queue = () => page.getByRole('region', { name: 'Activation jobs', exact: true });
    async function queueIds() {
      return Promise.all((await queue().getByRole('link', { name: 'View activation', exact: true }).all())
        .map(async link => new URL(await link.getAttribute('href'), origin).pathname.split('/').at(-1)));
    }

    await check('round14 typed audit links distinguish equal UUIDs and leave unknown or malformed targets inert', async () => {
      const events = await json(queryPath('/v1/admin/audit', { reference: tag + '-history' }));
      assert.equal(events.events.length, 5);
      await visit(historyPath({ reference: tag + '-history' }), 'Operator history');
      assert.equal(await history().locator('tbody tr').count(), 5);
      for (const [type, path, reference] of [
        ['person', '/admin/people/', tag + '-history-person'], ['application', '/admin/applications/', tag + '-history-application'],
        ['activation_job', '/admin/activations/', tag + '-history-job'],
      ]) {
        const row = auditRow(reference), target = row.locator('td').nth(3);
        assert.equal(await target.locator(`a[href="${path}${collision}"]`).count(), 1);
        const href = new URL(await target.getByRole('link', { name: 'History for this record', exact: true }).getAttribute('href'), origin);
        assertScope(href, { targetType: type, targetId: collision });
      }
      const known = auditRow(tag + '-history-person');
      await known.getByRole('link', { name: 'Person suspended', exact: true }).waitFor();
      await known.getByText('Recorded action code', { exact: true }).click();
      await known.getByText('person.suspended', { exact: true }).waitFor();
      for (const reference of [tag + '-history-unknown', tag + '-history-invalid']) assert.equal(await auditRow(reference).locator('td').nth(3).getByRole('link').count(), 0);
      const unknownAction = auditRow(tag + '-history-unknown').getByRole('link', { name: 'application.future_signal', exact: true });
      assertScope(new URL(await unknownAction.getAttribute('href'), origin), { action: 'application.future_signal' });
      assert.equal(await auditRow(tag + '-history-invalid').locator('td').nth(1).getByRole('link').count(), 0);
      await auditRow(tag + '-history-invalid').getByText('unrecognized-action', { exact: true }).waitFor();
    });
    await check('round14 record navigation keeps typed history and its actual CSV export separate from actor history', async () => {
      for (const [type, path, reference, heading, back] of [
        ['person', '/admin/people/', tag + '-history-person', 'Person record', 'Changes to this person'],
        ['application', '/admin/applications/', tag + '-history-application', appA.name, 'Application operator history'],
        ['activation_job', '/admin/activations/', tag + '-history-job', 'Private activation', 'This job’s operator history'],
      ]) {
        await visit(historyPath({ reference: tag + '-history' }), 'Operator history');
        await follow(auditRow(reference).locator('td').nth(3).locator(`a[href="${path}${collision}"]`), url => url.pathname === path + collision);
        await page.getByRole('heading', { name: heading, exact: true }).waitFor();
        await follow(page.getByRole('link', { name: back, exact: true }), url => url.pathname === '/admin/audit' && url.searchParams.get('targetType') === type);
        assertScope(new URL(page.url()), { targetType: type, targetId: collision });
        const actual = await json(queryPath('/v1/admin/audit', { targetType: type, targetId: collision }));
        assert.equal(actual.events.length, 1); assert(actual.events.every(event => event.targetType === type && event.targetId === collision));
        assert.equal(await history().locator('tbody tr').count(), 1);
        const href = new URL(await page.getByRole('link', { name: 'Export CSV', exact: true }).getAttribute('href'), origin);
        assertScope(href, { targetType: type, targetId: collision });
        const exported = await context.request.get(href.href);
        assert.equal(exported.status(), 200); assert.equal(exported.headers()['x-accesslobby-export-count'], '1');
        assert.match(exported.headers()['cache-control'] ?? '', /private.*no-store/);
        const csv = await exported.text(); privateAbsent(csv); assert.equal(csv.trimEnd().split('\r\n').length, 2);
        assert(csv.includes(`"${type}","${collision}"`));
      }
      await follow(history().getByRole('link', { name: 'Actions by this person', exact: true }), url => url.searchParams.has('actorPersonId'));
      assertScope(new URL(page.url()), { actorPersonId: actors.owner.id });
      const actorEvents = await json(queryPath('/v1/admin/audit', { actorPersonId: actors.owner.id }));
      assert(actorEvents.events.length >= 5); assert(actorEvents.events.every(event => event.actorPersonId === actors.owner.id));
    });
    const filters = { status: 'failed', applicationId: appA.id };
    let first, last;
    await check('round14 actual activation responses acknowledge combined filters and keep UUID pages bounded and private', async () => {
      first = await json(queryPath('/v1/admin/activation-jobs', filters));
      assert.deepEqual(first.filters, filters); assert.equal(first.jobs.length, 25); assert(first.nextCursor);
      last = await json(queryPath('/v1/admin/activation-jobs', { ...filters, after: first.nextCursor }));
      assert.deepEqual(last.filters, filters); assert.equal(last.jobs.length, 7); assert.equal(last.nextCursor, null);
      const ids = [...first.jobs, ...last.jobs].map(job => job.id);
      assert.deepEqual(ids, jobs.filter(job => job.applicationId === appA.id && job.status === 'failed').map(job => job.id).sort());
      assert([...first.jobs, ...last.jobs].every(job => job.applicationId === appA.id && job.status === 'failed'));
      assert.equal([...first.jobs, ...last.jobs].find(job => job.attempt === 5).retryable, false);
      const running = await json(queryPath('/v1/admin/activation-jobs', { status: 'running', applicationId: appB.id }));
      assert.equal(running.jobs.length, 1);
      for (const field of ['lease_token', 'requester_grant_version', 'reviewer_grant_version']) assert(!JSON.stringify(running).includes(field));
      await json('/v1/admin/activation-jobs?status=failed&status=queued', 'reader', 400);
    });
    await check('round14 native activation filters preserve next and first pages then reset cursors without scheduling work', async () => {
      for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await visit(queuePath(filters), 'Activation jobs');
        assert.deepEqual(await queueIds(), first.jobs.map(job => job.id));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Activation queue overflows the viewport');
      }
      const next = page.getByRole('link', { name: 'Next page', exact: true });
      assertScope(new URL(await next.getAttribute('href'), origin), { ...filters, after: first.nextCursor });
      await follow(next, url => url.searchParams.get('after') === first.nextCursor);
      assert.deepEqual(await queueIds(), last.jobs.map(job => job.id));
      await follow(page.getByRole('link', { name: 'First page', exact: true }), url => !url.searchParams.has('after'));
      assertScope(new URL(page.url()), filters); assert.deepEqual(await queueIds(), first.jobs.map(job => job.id));
      // Change a filter while viewing the second page: native GET must remove
      // that page's cursor and display the first matching queued record.
      await follow(page.getByRole('link', { name: 'Next page', exact: true }), url => url.searchParams.has('after'));
      await page.getByLabel('Job state', { exact: true }).selectOption('queued');
      await follow(page.getByRole('button', { name: 'Apply filters', exact: true }), url => url.searchParams.get('status') === 'queued' && !url.searchParams.has('after'));
      assertScope(new URL(page.url()), { status: 'queued', applicationId: appA.id });
      assert.deepEqual(await queueIds(), jobs.filter(job => job.applicationId === appA.id && job.status === 'queued').map(job => job.id));
      await page.getByLabel('Application ID', { exact: true }).fill(appB.id);
      await follow(page.getByRole('button', { name: 'Apply filters', exact: true }), url => url.searchParams.get('applicationId') === appB.id);
      const empty = await json(queryPath('/v1/admin/activation-jobs', { status: 'queued', applicationId: appB.id }));
      assert.deepEqual(empty.filters, { status: 'queued', applicationId: appB.id }); assert.equal(empty.jobs.length, 0);
      await page.getByText('No activation jobs match these filters.', { exact: true }).waitFor();
      await page.getByLabel('Job state', { exact: true }).selectOption('failed');
      await follow(page.getByRole('button', { name: 'Apply filters', exact: true }), url => url.searchParams.get('status') === 'failed');
      assert.deepEqual(await queueIds(), jobs.filter(job => job.applicationId === appB.id && job.status === 'failed').map(job => job.id));
      assert.equal(await page.getByRole('button', { name: 'Retry activation', exact: true }).count(), 0);
      await follow(page.getByRole('link', { name: 'Clear filters', exact: true }), url => url.pathname === '/admin/activations' && url.search === '');
      assert.equal(await page.getByLabel('Job state', { exact: true }).inputValue(), '');
      assert.equal(await page.getByLabel('Application ID', { exact: true }).inputValue(), '');
      const after = (await pool.query('SELECT id,status,attempt FROM application_activation_jobs WHERE application_id=ANY($1::uuid[]) ORDER BY id', [apps.map(app => app.id)])).rows;
      assert.deepEqual(after, before); assert.equal(browserMutations, 0); assert.deepEqual(pageErrors, []);
    });
    await check('round14 filtered history and activation pages reject the same browser after its current read grant ends', async () => {
      await manageOperatorRole(pool, actors.reader.id, 'revoke', 'support_reader', tag + '-revoke');
      await json(queryPath('/v1/admin/audit', { targetType: 'person', targetId: collision }), 'reader', 403);
      await json(queryPath('/v1/admin/activation-jobs', filters), 'reader', 403);
      await visit(queuePath(filters), 'Operator access required');
      assert.equal(await queue().count(), 0);
      await visit(historyPath({ targetType: 'person', targetId: collision }), 'Operator access required');
      assert.equal(await history().count(), 0); assert.deepEqual(pageErrors, []);
    });
    return { scope: 'owned loopback PostgreSQL/Nest/production Next/Chromium; synthetic local authentication',
      typedRecordNavigation: 'PASS', unknownTargetsInert: 'PASS', typedCsvScope: 'PASS',
      acknowledgedQueueFilters: 'PASS', nativeQueuePaginationAndReset: 'PASS', currentReadAuthority: 'PASS',
      nativeWithoutJavaScript: true, browserMutations, browserRuntimeErrors: pageErrors.length,
      workerExecutionVerified: false, liveIam: 'NOT RUN', staging: 'NOT RUN', production: 'NOT RUN' };
  } finally {
    // Append-only fixture history remains in the caller's uniquely owned schema;
    // its existing teardown drops that schema without touching another dataset.
    for (const context of contexts) await context.close();
  }
}
