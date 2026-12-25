/** Bounded organization workspace in the caller's owned loopback production
 * fixture. Local synthetic authentication proves no staging or live IAM result. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { parseOrganizationOverview, parseOrganizationMembers, parseOrganizationInvitations } from '../../apps/web/lib/organization-workspace.ts';

export async function runRound14OrganizationWorkspaceSmoke({ pool, issuer, apiOrigin, origin, mint, contextFor, check, noPrivateValues }) {
  for (const url of [issuer, apiOrigin, origin]) assert(['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
  const suffix = randomBytes(5).toString('hex').padStart(12, '0'), tag = 'organization-workspace-' + suffix, secrets = new Set(), contexts = [], pages = {}, tokens = {};
  const actors = Object.fromEntries(['owner', 'admin', 'member', 'outside', 'recipient'].map((name, i) => [name,
    { id: `${['ffffffff', '20000000', '10000000', '30000000', '60000000'][i]}-0000-4000-8000-${suffix}`, subject: randomUUID(), sid: randomUUID() }]));
  const generated = (prefix, n) => `${prefix}-0000-4000-8000-${(BigInt('0x' + suffix) + BigInt(n + 1)).toString(16).padStart(12, '0')}`;
  const roster = Array.from({ length: 30 }, (_, i) => generated('10000000', i)), targets = [actors.recipient.id, ...Array.from({ length: 34 }, (_, i) => generated('60000000', i))];
  const people = [...new Set([...Object.values(actors).map(x => x.id), ...roster, ...targets])];
  let organizationId, runtimeErrors = 0;
  const privateAbsent = value => { noPrivateValues(value); const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert(!text.includes(secret), 'Private workspace authentication reached output'); };
  const api = async (path, name = 'owner', status = 200, method = 'GET', body) => {
    const response = await fetch(apiOrigin + path, { method, headers: { authorization: 'Bearer ' + tokens[name], ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, status); assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const value = await response.json(); privateAbsent(value);
    if (status === 200) {
      const request = new URL(path, apiOrigin), match = /^\/v1\/organizations\/([0-9a-f-]{36})\/(overview|members|invitations)$/.exec(request.pathname);
      if (match) {
        const personId = actors[name].id, query = Object.fromEntries(request.searchParams), organizationId = match[1];
        const parsed = match[2] === 'overview' ? parseOrganizationOverview(value, organizationId, personId) :
          match[2] === 'members' ? parseOrganizationMembers(value, organizationId, personId, query) :
          parseOrganizationInvitations(value, organizationId, personId, query);
        assert(parsed, 'Actual organization API response did not satisfy its strict web contract');
      }
    }
    return value;
  };
  const visit = async (name, path) => {
    const page = pages[name], response = await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    assert.match(response.headers()['cache-control'] ?? '', /no-store/); privateAbsent(await page.content());
    // Second choices sit behind one press; these checks open them all.
    await page.locator('details.fold').evaluateAll(folds => folds.forEach(fold => { fold.open = true; })); return page;
  };
  const membersCard = page => page.locator('section.surface-card').filter({ has: page.getByRole('heading', { name: 'Members', exact: true }) });
  const invitationIds = Array.from({ length: 35 }, (_, i) => generated('40000000', i));
  try {
    await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [people]);
    for (const [name, actor] of Object.entries(actors)) {
      secrets.add(actor.subject); secrets.add(actor.sid);
      await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, actor.subject, actor.id]);
      tokens[name] = await mint(actor); secrets.add(tokens[name]);
      const context = await contextFor(tokens[name], { javaScriptEnabled: false, serviceWorkers: 'block' }); contexts.push(context);
      pages[name] = await context.newPage(); pages[name].setDefaultTimeout(15000); pages[name].on('pageerror', () => runtimeErrors++);
    }
    organizationId = (await api('/v1/organizations', 'owner', 201, 'POST', { name: tag })).id;
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) SELECT $1::uuid,unnest($2::uuid[]),'member','active'", [organizationId, [actors.member.id, ...roster]]);
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [organizationId, actors.admin.id]);
    for (let i = 0; i < targets.length; i++) {
      const state = ['expired', 'pending', 'declined', 'revoked', 'accepted'][i % 5];
      await pool.query(`INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at,created_at,decided_at)
        VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+$7::interval,clock_timestamp()-interval '8 days',
          CASE WHEN $6='pending' THEN NULL ELSE clock_timestamp()-interval '2 days' END)`,
      [invitationIds[i], organizationId, targets[i], actors.owner.id, i === 5 || i === 6 ? 'administrator' : 'member',
        state === 'expired' ? 'pending' : state, state === 'expired' ? '-1 day' : '1 day']);
    }
    await check('round14 organization workspace bounds rosters and retains owner authority beyond the first page', async () => {
      const page = await visit('owner', `/organizations/${organizationId}`), card = membersCard(page);
      await page.getByRole('heading', { name: tag, exact: true }).waitFor();
      assert.equal(await card.locator('li').count(), 25);
      assert.equal(await card.getByRole('button', { name: 'Save role', exact: true }).count(), 25);
      assert(!(await card.textContent()).includes(actors.owner.id));
      assert.equal((await api(`/v1/organizations/${organizationId}/overview`)).viewerRole, 'owner');
      const firstIds = await card.locator('li > div [title]').evaluateAll(items => items.map(item => item.title));
      await page.getByRole('link', { name: 'Next members', exact: true }).click();
      await page.waitForURL(url => url.searchParams.get('section') === 'members' && !!url.searchParams.get('after'));
      const nextIds = await membersCard(page).locator('li > div [title]').evaluateAll(items => items.map(item => item.title));
      assert.equal(nextIds.length, 8); assert.equal(new Set([...firstIds, ...nextIds]).size, 33);
      assert(nextIds.includes(actors.owner.id)); privateAbsent(await page.content());
    });
    await check('round14 organization native member filters reset cursors and restrict results', async () => {
      const page = pages.owner;
      await page.getByLabel('Filter members by role', { exact: true }).selectOption('administrator');
      await page.getByRole('button', { name: 'Find members', exact: true }).click();
      await page.waitForURL(url => url.searchParams.get('role') === 'administrator' && !url.searchParams.has('after'));
      assert.equal(await membersCard(page).locator('li').count(), 1);
      assert.deepEqual(await membersCard(page).locator('li > div [title]').evaluateAll(items => items.map(item => item.title)), [actors.admin.id]);
      await page.getByRole('link', { name: 'Reset member filters', exact: true }).click();
      await page.waitForURL(url => url.searchParams.get('section') === 'members' && !url.searchParams.has('role'));
      assert.equal(await membersCard(page).locator('li').count(), 25); privateAbsent(await page.content());
    });
    await check('round14 organization invitation history filters expired and terminal stored states without JavaScript', async () => {
      const page = await visit('owner', `/organizations/${organizationId}?section=invitations`);
      await page.getByLabel('Invitation status', { exact: true }).selectOption('expired');
      await page.getByRole('button', { name: 'Find invitations', exact: true }).click();
      await page.waitForURL(url => url.searchParams.get('status') === 'expired');
      assert.equal(await page.getByRole('button', { name: 'Create replacement invitation', exact: true }).count(), 7);
      assert((await page.content()).includes(actors.recipient.id));
      await page.getByLabel('Invitation status', { exact: true }).selectOption('accepted');
      await page.getByRole('button', { name: 'Find invitations', exact: true }).click();
      await page.waitForURL(url => url.searchParams.get('status') === 'accepted');
      assert.equal(await page.getByRole('button', { name: 'Create replacement invitation', exact: true }).count(), 0);
      assert.equal(await page.locator('ul.context-list > li > div > strong').filter({ hasText: /^Accepted$/ }).count(), 7); privateAbsent(await page.content());
    });
    await check('round14 organization outbox enforces ordinary-member and administrator boundaries', async () => {
      const ordinary = await visit('member', `/organizations/${organizationId}?section=invitations`);
      await ordinary.getByRole('heading', { name: 'Invitation management is unavailable', exact: true }).waitFor();
      assert.equal(await ordinary.getByRole('button', { name: 'Create invitation', exact: true }).count(), 0);
      await api(`/v1/organizations/${organizationId}/invitations`, 'member', 403);
      await api(`/v1/organizations/${organizationId}/overview`, 'outside', 404);
      const admin = await visit('admin', `/organizations/${organizationId}?section=invitations&role=administrator`);
      assert.equal(await admin.getByRole('button', { name: 'Create replacement invitation', exact: true }).count(), 0);
      assert.equal(await admin.getByRole('button', { name: 'Revoke invitation', exact: true }).count(), 0); privateAbsent(await admin.content());
    });
    let replacementId;
    await check('round14 organization deliberate replacement creates a new seven-day invitation and keeps old links ended', async () => {
      const page = await visit('owner', `/organizations/${organizationId}?section=invitations&invitationId=${invitationIds[0]}`);
      const before = Date.now();
      await page.getByRole('checkbox', { name: 'Create a new seven-day invitation for this person and role.', exact: true }).check();
      await page.getByRole('button', { name: 'Create replacement invitation', exact: true }).click();
      await page.waitForURL(url => url.searchParams.get('section') === 'invitations' && !!url.searchParams.get('invitationId') && url.searchParams.get('invitationId') !== invitationIds[0]);
      replacementId = new URL(page.url()).searchParams.get('invitationId');
      const current = await api(`/v1/organizations/${organizationId}/invitations?invitationId=${replacementId}`);
      assert.equal(current.invitations.length, 1); assert.equal(current.invitations[0].personId, actors.recipient.id);
      assert.equal(current.invitations[0].role, 'member');
      assert(Date.parse(current.invitations[0].expiresAt) >= before + 7 * 86400000 && Date.parse(current.invitations[0].expiresAt) <= Date.now() + 7 * 86400000);
      assert.equal((await api(`/v1/invitations/${invitationIds[0]}`, 'recipient')).invitation.status, 'revoked');
      const old = await api(`/v1/organizations/${organizationId}/invitations?invitationId=${invitationIds[0]}`);
      assert.equal(old.invitations[0].canReplace, false);
      assert.equal(new URL(page.url()).searchParams.has('notice'), false); privateAbsent(await page.content());
    });
    await check('round14 organization replacement remains recipient-bound and duplicate or hostile requests create no invitation', async () => {
      const before = (await pool.query('SELECT count(*)::int AS count FROM organization_invitations WHERE organization_id=$1', [organizationId])).rows[0].count;
      const body = new URLSearchParams({ intent: 'replace', invitationId: invitationIds[0], personId: actors.recipient.id, role: 'member', confirmReplacement: 'yes' });
      const duplicate = await contexts[0].request.post(origin + `/organizations/${organizationId}/invitations/action`,
        { headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, data: body.toString(), maxRedirects: 0 });
      assert.equal(duplicate.status(), 303); assert.equal(new URL(duplicate.headers().location).searchParams.get('error'), 'replacement_unavailable');
      const csrf = await contexts[0].request.post(origin + `/organizations/${organizationId}/invitations/action`,
        { headers: { origin: 'https://outside.invalid', 'content-type': 'application/x-www-form-urlencoded' }, data: body.toString(), maxRedirects: 0 });
      assert.equal(csrf.status(), 403);
      assert.equal((await pool.query('SELECT count(*)::int AS count FROM organization_invitations WHERE organization_id=$1', [organizationId])).rows[0].count, before);
      const recipient = await visit('recipient', `/invitations/${replacementId}`);
      await recipient.getByRole('checkbox').check(); await recipient.getByRole('button', { name: 'Accept invitation', exact: true }).click();
      await recipient.waitForURL(url => url.searchParams.get('notice') === 'accepted');
      assert.equal((await api(`/v1/organizations/${organizationId}/overview`, 'recipient')).viewerRole, 'member');
      privateAbsent(await recipient.content());
    });
    assert.equal(runtimeErrors, 0);
    return { scope: 'owned loopback PostgreSQL/Nest/production Next/Chromium; synthetic local authentication',
      boundedMemberPages: 'PASS', nativeFilters: 'PASS', invitationHistory: 'PASS', deliberateReplacement: 'PASS',
      managerAndRecipientBoundaries: 'PASS', nativeWithoutJavaScript: true, browserRuntimeErrors: runtimeErrors,
      strictWorkspaceDtoContracts: true,
      liveIam: 'NOT RUN', staging: 'NOT RUN', production: 'NOT RUN' };
  } finally {
    for (const context of contexts) await context.close();
    if (organizationId) {
      // Organization history is append-only (migration 018). This owned
      // disposable fixture removes its own rows so later checks in the shared
      // smoke schema see no extra records. As the schema owner it suspends the
      // history trigger only inside this transaction; a failure rolls it back.
      const cleanup = await pool.connect();
      try {
        await cleanup.query('BEGIN');
        await cleanup.query('ALTER TABLE organization_events DISABLE TRIGGER organization_events_append_only');
        for (const table of ['organization_events', 'organization_invitations', 'organization_email_invitations', 'organization_memberships']) await cleanup.query(`DELETE FROM ${table} WHERE organization_id=$1`, [organizationId]);
        await cleanup.query('ALTER TABLE organization_events ENABLE TRIGGER organization_events_append_only');
        // Deleting a membership keeps its period (036), so the fixture's periods go the same way.
        await cleanup.query('ALTER TABLE organization_membership_periods DISABLE TRIGGER organization_membership_periods_guard');
        await cleanup.query('DELETE FROM organization_membership_periods WHERE organization_id=$1', [organizationId]);
        await cleanup.query('ALTER TABLE organization_membership_periods ENABLE TRIGGER organization_membership_periods_guard');
        await cleanup.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
        await cleanup.query('COMMIT');
      } catch (error) { await cleanup.query('ROLLBACK'); throw error; }
      finally { cleanup.release(); }
    }
    for (const actor of Object.values(actors)) await pool.query('DELETE FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [issuer, actor.sid]);
    await pool.query('DELETE FROM iam_subject_links WHERE person_id=ANY($1::uuid[])', [people]);
    // Authority events (EVT-001) are append-only too and name the acting person.
    // Remove this fixture's own events the same way, in one transaction. Stream
    // revisions stay: they reference nothing and only ever advance.
    const scopes = organizationId ? [...people, organizationId] : people;
    const events = await pool.connect();
    try {
      await events.query('BEGIN');
      await events.query('ALTER TABLE authority_events DISABLE TRIGGER authority_events_append_only');
      await events.query(`DELETE FROM authority_event_deliveries WHERE event_id IN
        (SELECT id FROM authority_events WHERE person_id=ANY($1::uuid[]) OR scope_id=ANY($2::uuid[]))`, [people, scopes]);
      await events.query('DELETE FROM authority_events WHERE person_id=ANY($1::uuid[]) OR scope_id=ANY($2::uuid[])', [people, scopes]);
      await events.query('ALTER TABLE authority_events ENABLE TRIGGER authority_events_append_only');
      await events.query('COMMIT');
    } catch (error) { await events.query('ROLLBACK'); throw error; }
    finally { events.release(); }
    await pool.query('DELETE FROM persons WHERE id=ANY($1::uuid[])', [people]);
  }
}
