/** Production Next/native-form organization qualification in the caller's owned
 * loopback PostgreSQL/API/Chromium fixture. Synthetic local authentication is
 * not live IAM, staging, physical-device or production acceptance. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { parseOrganizationOverview, parseOrganizationMembers, parseOrganizationInvitations } from '../../apps/web/lib/organization-workspace.ts';
import { runRound14OrganizationWorkspaceSmoke } from './round14-org-workspace-smoke.mjs';

export async function runOrganizationJourneysSmoke({ browser, pool, issuer, apiOrigin, origin, mint, contextFor, check, noPrivateValues }) {
  for (const endpoint of [issuer, apiOrigin, origin]) assert(['127.0.0.1', 'localhost'].includes(new URL(endpoint).hostname));
  const tag = 'organization-journey-' + randomBytes(5).toString('hex'), secrets = new Set(), contexts = [], pages = {};
  const actors = Object.fromEntries(['owner', 'admin', 'member', 'outside'].map(name => [name, { id: randomUUID(), subject: randomUUID(), sid: randomUUID() }]));
  const tokens = {};
  let runtimeErrors = 0, organizationId;
  const privateAbsent = value => {
    noPrivateValues(value); const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) assert(!text.includes(secret), 'Private organization fixture authentication reached output');
  };
  const api = async (path, name = 'owner', status = 200, method = 'GET', body) => {
    const response = await fetch(apiOrigin + path, { method, headers: { authorization: 'Bearer ' + tokens[name], ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, status, 'Unexpected organization API status');
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const value = await response.json(); privateAbsent(value); return value;
  };
  const document = async (name, path, heading) => {
    const page = pages[name], response = await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    assert.match(response.headers()['cache-control'] ?? '', /no-store/);
    if (heading) await page.getByRole('heading', { name: heading, exact: true }).waitFor({ state: 'visible' });
    // Second choices sit behind one press; these checks open them all.
    await page.locator('details.fold').evaluateAll(folds => folds.forEach(fold => { fold.open = true; }));
    privateAbsent(await page.content()); return page;
  };
  const submit = async (page, button, path, key, value) => {
    const navigation = page.waitForURL(url => url.pathname === path && url.searchParams.get(key) === value);
    await button.click(); await navigation; privateAbsent(await page.content());
  };
  const memberRow = (page, id) => page.locator('li').filter({ has: page.locator(`[title="${id}"]`) });
  // NAM-001: someone who shared no name is labelled with the start of their ID.
  const unnamed = id => `member with ID ${id.slice(0, 8)}`;
  const invite = async (actor, target, role = 'member') => {
    const page = await document(actor, `/organizations/${organizationId}`, tag);
    await page.getByLabel('AccessLobby ID', { exact: true }).fill(actors[target].id);
    await page.getByLabel('Organization role', { exact: true }).selectOption(role);
    await submit(page, page.getByRole('button', { name: 'Create invitation', exact: true }), `/organizations/${organizationId}`, 'notice', 'invite');
    return (await api('/v1/contexts', target)).invitations.find(row => row.organizationId === organizationId);
  };
  const role = async (target, value) => {
    const page = await document('owner', `/organizations/${organizationId}`, tag), row = memberRow(page, actors[target].id);
    await row.getByRole('combobox').selectOption(value);
    await submit(page, row.getByRole('button', { name: 'Save role', exact: true }), `/organizations/${organizationId}`, 'notice', 'role');
  };
  // MBR-001: every removal goes through the page that shows its effects first.
  const removeMember = async (actor, target) => {
    const page = await document(actor, `/organizations/${organizationId}`, tag);
    await memberRow(page, target).getByRole('link', { name: `Remove member ${unnamed(target)}`, exact: true }).click();
    await page.getByRole('heading', { name: `Remove from ${tag}?`, exact: true }).waitFor();
    await page.getByText('Their membership ends now.', { exact: true }).waitFor();
    await submit(page, page.getByRole('button', { name: 'Remove 1 person', exact: true }), `/organizations/${organizationId}/leavers`, 'notice', 'removed');
  };
  const refusedLastOwner = async page => {
    await page.getByRole('link', { name: 'Leave organization', exact: true }).click();
    await page.getByText('The organization would have no owner. Make someone else an owner first.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: `Leave ${tag}`, exact: true }).count(), 0);
  };
  try {
    for (const [name, actor] of Object.entries(actors)) {
      secrets.add(actor.subject); secrets.add(actor.sid);
      await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor.id]);
      await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, actor.subject, actor.id]);
      tokens[name] = await mint(actor); secrets.add(tokens[name]);
      // These fresh owned legacy envelopes intentionally exercise native forms
      // with scripts disabled. Genuine Code+PKCE is qualified separately.
      const context = await contextFor(tokens[name], { javaScriptEnabled: false, serviceWorkers: 'block', reducedMotion: 'reduce' }); contexts.push(context);
      pages[name] = await context.newPage(); pages[name].setDefaultTimeout(15000); pages[name].on('pageerror', () => runtimeErrors++);
    }
    await check('organization journey creates through a native form and rejects a final-owner departure', async () => {
      const page = await document('owner', '/contexts', 'Personal & organizations');
      await page.getByLabel('Organization name', { exact: true }).fill(tag);
      await page.getByLabel('Your name for this organization (optional)', { exact: true }).fill('Ama Mensah');
      const navigation = page.waitForURL(url => /^\/organizations\/[a-f0-9-]{36}$/.test(url.pathname) && url.searchParams.get('notice') === 'created');
      await page.getByRole('button', { name: 'Create organization', exact: true }).click(); await navigation;
      organizationId = new URL(page.url()).pathname.split('/').at(-1);
      await refusedLastOwner(page);
      assert.equal((await api(`/v1/organizations/${organizationId}`)).members[0].role, 'owner');
      const overview = parseOrganizationOverview(await api(`/v1/organizations/${organizationId}/overview`), organizationId, actors.owner.id);
      assert(overview); assert.equal(overview.viewerRole, 'owner'); assert.equal(overview.organization.name, tag);
      const members = parseOrganizationMembers(await api(`/v1/organizations/${organizationId}/members`), organizationId, actors.owner.id);
      assert(members); assert.deepEqual(members.members, [{ personId: actors.owner.id, role: 'owner', name: 'Ama Mensah' }]); assert.equal(members.nextCursor, null);
      const invitations = parseOrganizationInvitations(await api(`/v1/organizations/${organizationId}/invitations`), organizationId, actors.owner.id);
      assert(invitations); assert.deepEqual(invitations.invitations, []); assert.equal(invitations.nextCursor, null);
    });
    await check('organization journey direct invitation GET is inert and recipient-bound before native acceptance', async () => {
      const invitation = await invite('owner', 'admin', 'administrator'); assert(invitation);
      await document('outside', `/invitations/${invitation.id}`, 'Organization invitation');
      await pages.outside.getByText('This invitation is not available to this account.', { exact: true }).waitFor();
      const page = await document('admin', `/invitations/${invitation.id}`, 'Organization invitation');
      assert.equal((await api('/v1/contexts', 'admin')).contexts.length, 1);
      await page.getByRole('checkbox').check(); await submit(page, page.getByRole('button', { name: 'Accept invitation', exact: true }), `/invitations/${invitation.id}`, 'notice', 'accepted');
      assert.equal((await api(`/v1/organizations/${organizationId}`, 'admin')).role, 'administrator');
      const overview = parseOrganizationOverview(await api(`/v1/organizations/${organizationId}/overview`, 'admin'), organizationId, actors.admin.id);
      assert(overview); assert.equal(overview.viewerRole, 'administrator');
      const accepted = parseOrganizationInvitations(await api(`/v1/organizations/${organizationId}/invitations?invitationId=${invitation.id}`), organizationId, actors.owner.id, { invitationId: invitation.id });
      assert(accepted); assert.equal(accepted.invitations.length, 1); assert.equal(accepted.invitations[0].status, 'accepted');
      assert.equal(accepted.invitations[0].canReplace, false);
    });
    await check('organization journey accepts and selects membership with native account forms without JavaScript', async () => {
      await invite('admin', 'member'); const page = await document('member', '/contexts', 'Personal & organizations');
      await submit(page, page.getByRole('button', { name: 'Accept', exact: true }), '/contexts', 'notice', 'accept');
      await page.getByText('Selected in AccessLobby: Personal use', { exact: true }).waitFor();
      await submit(page, page.getByRole('button', { name: 'Select organization', exact: true }), '/contexts', 'notice', 'selected');
      await page.getByText(`Selected in AccessLobby: ${tag}`, { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Selected here', exact: true }).count(), 1);
    });
    await check('organization journey ordinary and administrator roles cannot promote themselves or administer owners', async () => {
      const page = await document('member', `/organizations/${organizationId}`, tag);
      assert.equal(await page.getByRole('button', { name: 'Create invitation', exact: true }).count(), 0);
      await api(`/v1/organizations/${organizationId}/members/${actors.admin.id}`, 'admin', 403, 'PATCH', { role: 'owner' });
      await api(`/v1/organizations/${organizationId}/members/${actors.owner.id}`, 'admin', 403, 'DELETE');
      await api(`/v1/organizations/${organizationId}/invitations`, 'member', 403, 'POST', { personId: actors.outside.id, role: 'member' });
      const members = parseOrganizationMembers(await api(`/v1/organizations/${organizationId}/members`, 'member'), organizationId, actors.member.id);
      assert(members); assert.equal(members.viewerRole, 'member'); assert.equal(members.members.length, 3);
      // NAM-001: a member sees a shared name; an owner can limit the list to managers and back.
      await memberRow(page, actors.owner.id).getByText('Ama Mensah', { exact: true }).waitFor();
      for (const visibleTo of ['managers', 'everyone']) {
        await api(`/v1/organizations/${organizationId}/member-list`, 'admin', 403, 'PUT', { visibleTo });
        await api(`/v1/organizations/${organizationId}/member-list`, 'owner', 200, 'PUT', { visibleTo });
        const limited = await api(`/v1/organizations/${organizationId}/members`, 'member');
        assert.equal(limited.members.length, 3); // Owner, administrator and themselves either way.
      }
      await api(`/v1/organizations/${organizationId}/invitations`, 'member', 403);
      await api(`/v1/organizations/${organizationId}/overview`, 'outside', 404);
    });
    await check('organization journey arranges a branch and a team, and the member finds themselves in it', async () => {
      const path = `/organizations/${organizationId}/structure`, created = async (name, kind, inside) => {
        const page = await document('admin', path, 'Branches, departments and teams');
        await page.getByLabel('Name', { exact: true }).fill(name); await page.getByLabel('Kind', { exact: true }).selectOption(kind);
        await page.getByLabel('Inside', { exact: true }).selectOption(inside);
        const navigation = page.waitForURL(url => url.pathname.startsWith(path + '/') && url.searchParams.get('notice') === 'created');
        await page.getByRole('button', { name: 'Add', exact: true }).click(); await navigation; return new URL(page.url()).pathname;
      };
      const branch = await created('Accra', 'branch', ''), team = await created('Kitchen', 'team', branch.split('/').at(-1));
      const page = pages.admin;
      await page.getByRole('checkbox', { name: actors.member.id.slice(0, 8) }).check();
      await submit(page, page.getByRole('button', { name: 'Add chosen people', exact: true }), team, 'notice', 'add');
      await submit(page, page.getByRole('button', { name: `Make lead: ${unnamed(actors.member.id)}`, exact: true }), team, 'notice', 'set_lead');
      const seen = await document('member', path, 'Branches, departments and teams');
      await seen.getByText('You lead this', { exact: true }).waitFor();
      assert.equal(await seen.locator('main form[method="post"]').count(), 0);
      await api(`/v1/organizations/${organizationId}/units`, 'member', 403, 'POST', { kind: 'team', name: 'Refused', parentId: null });
      await api(`/v1/organizations/${organizationId}/units`, 'outside', 404);
      await document('admin', branch, 'Accra');
      assert.equal(await page.getByRole('button', { name: 'Close Accra', exact: true }).count(), 0, 'a branch with a team inside cannot be closed');
      await submit(page, (await document('admin', team, 'Kitchen')).getByRole('button', { name: 'Close Kitchen', exact: true }), path, 'notice', 'closed');
      assert.equal((await api(`/v1/organizations/${organizationId}/units`, 'member')).units.length, 1);
    });
    await check('organization journey gives an app to a whole branch, and joining, leaving or stopping changes exactly that', async () => {
      const appId = randomUUID(), client = tag + '-company', appName = 'Organization company app';
      const publisher = await api('/v1/organizations', 'owner', 201, 'POST', { name: tag + ' publisher' });
      await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,visibility,admission,status,trust_class,activated_at,origin_challenge,origin_verified_at)
        VALUES($1,$2,$3,$4,$5,'https://organization-company.example.test/callback','https://organization-company.example.test/',
        'hidden','grant_required','active','first_party',now(),'synthetic-fixture-proof',now())`, [appId, client, appName, actors.owner.id, publisher.id]);
      const { installation } = await api(`/v1/applications/${appId}/installations`, 'owner', 201, 'POST', { customerOrganizationId: organizationId });
      await api(`/v1/organization-installations/${installation.id}/confirmation`, 'owner', 200, 'POST',
        { decision: 'accept', expectedRevision: installation.revision, workspaceBindingRef: 'journey/one' });
      const held = async () => (await api(`/v1/organization-installations/${installation.id}/assignments`)).assignments
        .map(row => [row.personId, row.capability, row.sourceKind]);
      const branch = (await api(`/v1/organizations/${organizationId}/units`)).units.find(unit => unit.name === 'Accra');
      const path = `/organizations/${organizationId}/structure/${branch.id}`, given = [[actors.member.id, 'sales.read', 'group']];
      const add = async () => {
        const page = await document('admin', path, 'Accra');
        await page.getByRole('checkbox', { name: actors.member.id.slice(0, 8) }).check();
        await submit(page, page.getByRole('button', { name: 'Add chosen people', exact: true }), path, 'notice', 'add');
      };
      await add();
      const page = pages.admin;
      await page.getByLabel('App', { exact: true }).selectOption({ label: appName });
      await page.getByRole('checkbox', { name: 'See sales', exact: true }).check();
      await submit(page, page.getByRole('button', { name: 'Give to everyone here', exact: true }), path, 'notice', 'given');
      assert.deepEqual(await held(), given);
      await submit(page, page.getByRole('button', { name: `Remove from Accra: ${unnamed(actors.member.id)}`, exact: true }), path, 'notice', 'remove');
      assert.deepEqual(await held(), []);
      await add(); assert.deepEqual(await held(), given);
      const seen = await document('member', path, 'Accra');
      assert.equal(await seen.getByRole('heading', { name: 'Apps for everyone here', exact: true }).count(), 0);
      await api(`/v1/organizations/${organizationId}/units/${branch.id}/app-rules`, 'member', 404);
      await submit(page, page.getByRole('button', { name: `Stop giving ${appName}`, exact: true }), path, 'notice', 'stopped');
      assert.deepEqual(await held(), []);
    });
    await check('organization journey native revoke and decline preserve terminal invitation states without membership', async () => {
      const revoked = await invite('admin', 'outside'); let page = await document('admin', `/organizations/${organizationId}`, tag);
      await submit(page, memberRow(page, actors.outside.id).getByRole('button', { name: 'Revoke invitation', exact: true }), `/organizations/${organizationId}`, 'notice', 'revoke');
      assert.equal((await api(`/v1/invitations/${revoked.id}`, 'outside')).invitation.status, 'revoked');
      const declined = await invite('admin', 'outside'); page = await document('outside', `/invitations/${declined.id}`, 'Organization invitation');
      await page.getByRole('checkbox').check(); await submit(page, page.getByRole('button', { name: 'Decline invitation', exact: true }), `/invitations/${declined.id}`, 'notice', 'declined');
      assert.equal((await api('/v1/contexts', 'outside')).contexts.length, 1);
    });
    await check('organization journey invites an email address with no account, and only that confirmed address can accept', async () => {
      const address = `${tag}@example.test`, list = `/organizations/${organizationId}?section=email-invitations`;
      const newcomers = { newcomer: { email: address, email_verified: true }, unconfirmed: { email: address, email_verified: false },
        stranger: { email: 'someone-else@example.test', email_verified: true } };
      let page = await document('owner', list, 'Invite by email');
      await page.getByText('AccessLobby can’t send email here yet.').waitFor();
      await page.getByLabel('Email address', { exact: true }).fill(address.toUpperCase());
      const saved = page.waitForResponse(response => response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Create invitation link', exact: true }).click(); await saved;
      await page.getByText(address, { exact: true }).waitFor(); assert(!page.url().includes('%40') && !page.url().includes('@'));
      const { invitations } = await api(`/v1/organizations/${organizationId}/email-invitations`);
      assert.equal(invitations.length, 1); assert.equal(invitations[0].delivery, 'not_sent');
      const path = `/invitations/${invitations[0].id}`;
      // No person rows: each of these is somebody's first arrival after signing up.
      for (const [name, claims] of Object.entries(newcomers)) {
        const actor = { subject: randomUUID(), sid: randomUUID() }; secrets.add(actor.subject); secrets.add(actor.sid);
        tokens[name] = await mint(actor, 'accesslobby-web', claims); secrets.add(tokens[name]);
        const context = await contextFor(tokens[name], { javaScriptEnabled: false, serviceWorkers: 'block', reducedMotion: 'reduce' }); contexts.push(context);
        pages[name] = await context.newPage(); pages[name].setDefaultTimeout(15000); pages[name].on('pageerror', () => runtimeErrors++);
      }
      for (const name of ['stranger', 'unconfirmed', 'outside']) {
        page = await document(name, path, 'Organization invitation');
        await page.getByText('This invitation is not available to this account.', { exact: true }).waitFor();
        assert(!(await page.content()).includes(address), 'the invited address was shown to another account');
        await api(path.replace('/invitations/', '/v1/invitations/'), name, 404);
      }
      page = await document('newcomer', path, 'Organization invitation');
      await page.getByRole('checkbox').check(); await submit(page, page.getByRole('button', { name: 'Accept invitation', exact: true }), path, 'notice', 'accepted');
      assert.equal((await api(`/v1/organizations/${organizationId}`, 'newcomer')).role, 'member');
      page = await document('owner', list, 'Invite by email'); await page.locator('.context-list').getByText('Accepted').waitFor();
      const newcomerId = (await api('/v1/me', 'newcomer')).person.id;
      await removeMember('admin', newcomerId);
    });
    const appId = randomUUID(), client = tag + '-restricted';
    await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,status,trust_class,activated_at,origin_challenge,origin_verified_at)
      VALUES($1,$2,'Organization independent entry',$3,'https://organization-journey.example.test/callback','https://organization-journey.example.test/',
      'hidden','grant_required','active','first_party',now(),'synthetic-fixture-proof',now())`, [appId, client, actors.owner.id]);
    tokens.peer = await mint(actors.member, client); secrets.add(tokens.peer);
    await check('organization journey membership confers no app entry and removal preserves a separately issued entry grant', async () => {
      await api('/v1/application-entry', 'peer', 403);
      await api(`/v1/applications/${appId}/grants`, 'owner', 201, 'POST', { personId: actors.member.id });
      await removeMember('admin', actors.member.id);
      await api(`/v1/organizations/${organizationId}`, 'member', 404);
      assert.equal((await api('/v1/application-entry', 'peer')).admitted, true);
      await document('member', '/contexts', 'Personal & organizations');
      await pages.member.getByText('Selected in AccessLobby: Personal use', { exact: true }).waitFor();
      assert.equal(await pages.member.getByRole('button', { name: 'Select organization', exact: true }).count(), 0);
      assert.equal(await pages.member.getByRole('button', { name: 'Selected here', exact: true }).count(), 1);
    });
    await check('organization journey invites a list, reports an invitation, keeps contacts and changes several people at once', async () => {
      const path = `/organizations/${organizationId}`, list = `${path}?section=email-invitations`;
      let page = await document('owner', list, 'Invite by email');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.getByText('Invite several people at once', { exact: true }).click();
      await page.locator('#email-invite-list').fill('one@example.test\ntwo@example.test, one@example.test');
      await page.locator('#email-invite-list-name').fill('Ama Mensah');
      await submit(page, page.getByRole('button', { name: /^(Send invitations|Create invitation links)$/ }), path, 'notice', 'invited_all');
      for (const address of ['one@example.test', 'two@example.test']) await page.locator('.context-list').getByText(address, { exact: true }).waitFor();

      const invitation = await api(`/v1/organizations/${organizationId}/invitations`, 'owner', 201, 'POST', { personId: actors.outside.id, role: 'member', inviterName: 'Ama Mensah' });
      page = await document('outside', `/invitations/${invitation.id}`, 'Organization invitation');
      await page.getByText('Ama Mensah · an owner of this organization').waitFor();
      await page.getByText('Report this invitation', { exact: true }).click();
      await page.getByRole('radio', { name: 'It pretends to be someone else', exact: true }).check();
      await submit(page, page.getByRole('button', { name: 'Send report', exact: true }), `/invitations/${invitation.id}`, 'notice', 'reported');
      await page.getByText('You reported this invitation to AccessLobby.', { exact: true }).waitFor();
      assert.equal((await api(`/v1/invitations/${invitation.id}`, 'outside')).invitation.status, 'declined');
      page = await document('owner', `${path}?section=invitations&invitationId=${invitation.id}`, tag);
      assert(!/reported/i.test(await page.locator('main').innerText()), 'the organization learned of the report');

      page = await document('owner', `${path}?section=settings`, tag);
      await page.getByText('Add security contact', { exact: true }).click();
      await page.locator('#contact-security-email').fill('security@example.test');
      await submit(page, page.getByRole('button', { name: 'Save security contact', exact: true }), path, 'notice', 'contact');
      await page.locator('dd').getByText('security@example.test').waitFor();
      page = await document('admin', `${path}?section=settings`, tag); await page.locator('dd').getByText('security@example.test').waitFor();

      const people = [randomUUID(), randomUUID()];
      await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [people]);
      await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) SELECT $1,unnest($2::uuid[]),'member','active'", [organizationId, people]);
      for (const [change, button, notice] of [['administrator', 'Make administrator: 2 people', 'members_role'], ['remove', 'Remove 2 people', 'removed']]) {
        page = await document('owner', path, tag);
        for (const id of people) await page.getByRole('checkbox', { name: `Select ${unnamed(id)}`, exact: true }).check();
        await page.locator('#member-selection-change').selectOption(change);
        await page.getByRole('button', { name: 'Check what will change', exact: true }).click();
        await submit(page, page.getByRole('button', { name: button, exact: true }), change === 'remove' ? `${path}/leavers` : path, 'notice', notice);
        const roles = (await api(`/v1/organizations/${organizationId}`)).members.filter(row => people.includes(row.personId)).map(row => row.role);
        assert.deepEqual(roles, change === 'remove' ? [] : ['administrator', 'administrator']);
      }
    });
    await check('organization journey refuses a role or type change made from a page that is out of date', async () => {
      const path = `/organizations/${organizationId}`, target = `/v1/organizations/${organizationId}/members/${actors.admin.id}`;
      let page = await document('owner', path, tag), row = memberRow(page, actors.admin.id);
      await api(target, 'owner', 200, 'PATCH', { role: 'member' });
      await row.getByRole('combobox').selectOption('owner');
      await submit(page, row.getByRole('button', { name: 'Save role', exact: true }), path, 'error', 'stale_member_role');
      await page.getByRole('alert').filter({ hasText: 'your change was not saved' }).waitFor();
      assert.equal(await memberRow(page, actors.admin.id).locator('select[name="role"]').inputValue(), 'member');
      await role('admin', 'administrator');
      // The page scrolls smoothly, which the click below would take for a moving button.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      page = await document('owner', `${path}?section=settings`, tag);
      await api(`/v1/organizations/${organizationId}/profile`, 'owner', 200, 'PATCH', { organizationType: 'cooperative', businessCategory: null });
      await page.getByText('Change type or category', { exact: true }).click();
      await page.locator('#organization-profile-category').fill('Salon');
      await submit(page, page.getByRole('button', { name: 'Save organization type', exact: true }), path, 'error', 'stale_organization_profile');
      const current = await api(`/v1/organizations/${organizationId}`);
      assert.equal(current.organizationType, 'cooperative'); assert.equal(current.businessCategory, null);
      await page.getByText('Change type or category', { exact: true }).click();
      await page.locator('#organization-profile-category').fill('Salon');
      await submit(page, page.getByRole('button', { name: 'Save organization type', exact: true }), path, 'notice', 'profile');
      const saved = await api(`/v1/organizations/${organizationId}`);
      assert.equal(saved.organizationType, 'cooperative'); assert.equal(saved.businessCategory, 'Salon');
    });
    await check('organization journey native role transfer and departure leave one current owner protected', async () => {
      await role('admin', 'owner'); const page = await document('owner', `/organizations/${organizationId}`, tag);
      await page.getByRole('link', { name: 'Leave organization', exact: true }).click();
      await page.getByText('Your membership ends now.', { exact: true }).waitFor();
      await submit(page, page.getByRole('button', { name: `Leave ${tag}`, exact: true }), '/contexts', 'notice', 'leave');
      const next = await document('admin', `/organizations/${organizationId}`, tag);
      await refusedLastOwner(next);
      assert.equal((await api(`/v1/organizations/${organizationId}`, 'admin')).members.filter(row => row.role === 'owner').length, 1);
      const overview = parseOrganizationOverview(await api(`/v1/organizations/${organizationId}/overview`, 'admin'), organizationId, actors.admin.id);
      assert(overview); assert.equal(overview.viewerRole, 'owner');
      await api(`/v1/organizations/${organizationId}/overview`, 'owner', 404);
      await api(`/v1/organizations/${organizationId}/members`, 'owner', 404);
      await api(`/v1/organizations/${organizationId}/invitations`, 'owner', 404);
    });
    await check('organization journey native action rejects duplicate authority and cross-origin requests without mutation', async () => {
      const context = contexts[1], before = (await pool.query('SELECT count(*) FROM organization_events WHERE organization_id=$1', [organizationId])).rows[0].count;
      const body = new URLSearchParams({ intent: 'role', organizationId, personId: actors.admin.id, role: 'member' }); body.append('role', 'owner');
      const duplicate = await context.request.post(origin + '/contexts/action', { headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, data: body.toString(), maxRedirects: 0 });
      assert.equal(duplicate.status(), 400);
      const csrf = await context.request.post(origin + '/contexts/action', { headers: { origin: 'https://attacker.invalid', 'content-type': 'application/x-www-form-urlencoded' }, data: body.toString(), maxRedirects: 0 });
      assert.equal(csrf.status(), 403);
      assert.equal((await pool.query('SELECT count(*) FROM organization_events WHERE organization_id=$1', [organizationId])).rows[0].count, before);
    });
    await check('organization journey HTTP invitation queued behind an organization lock rejects an independently ended SID', async () => {
      const fresh = await api('/v1/organizations', 'owner', 201, 'POST', { name: tag + ' current-session fence' }), blocker = await pool.connect();
      try {
        await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [fresh.id]);
        const queued = fetch(apiOrigin + `/v1/organizations/${fresh.id}/invitations`, { method: 'POST', headers: { authorization: 'Bearer ' + tokens.owner, 'content-type': 'application/json' },
          body: JSON.stringify({ personId: actors.outside.id, role: 'member' }), signal: AbortSignal.timeout(7000) });
        let blocked = false;
        for (let i = 0; i < 200; i++) { if ((await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rowCount) { blocked = true; break; }
          await new Promise(resolve => setTimeout(resolve, 10)); }
        assert(blocked, 'Expected actual HTTP organization lock wait');
        await pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [issuer, actors.owner.sid]);
        await blocker.query('COMMIT'); const response = await queued; assert.equal(response.status, 401); assert.equal((await response.json()).error, 'session_ended');
        assert.equal((await pool.query('SELECT count(*) FROM organization_invitations WHERE organization_id=$1', [fresh.id])).rows[0].count, '0');
        await api(`/v1/organizations/${organizationId}`, 'admin');
        await api(`/v1/organizations/${fresh.id}/overview`, 'owner', 401);
      } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    });
    const organizationWorkspace = await runRound14OrganizationWorkspaceSmoke({ pool, issuer, apiOrigin, origin, mint, contextFor, check, noPrivateValues });
    assert.equal(runtimeErrors, 0);
    return { scope: 'isolated PostgreSQL, Nest, production Next and Chromium; synthetic local authentication', nativeWithoutJavaScript: true,
      organizationWorkspace,
      organizations: 'PASS', currentSessionFence: 'PASS', appEntryIndependence: 'PASS', browserRuntimeErrors: runtimeErrors,
      liveIam: 'NOT RUN', staging: 'NOT RUN', production: 'NOT RUN' };
  } finally { for (const context of contexts) await context.close(); }
}
