/** Joined operator-role acceptance (ROL-001) inside operator-console-smoke's
 * isolated PostgreSQL/API/production Next/Chromium fixture. Synthetic local
 * authentication is never evidence of live IAM or staging. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { manageOperatorRole } = await import(pathToFileURL(resolve(root, 'apps/api/dist/manage-operator.js')).href);

export async function runOperatorRolesSmoke({ pool, issuer, origin, mint, contextFor, check, noPrivateValues, artifacts }) {
  const people = Object.fromEntries(['owner', 'helper'].map(name => [name, { id: randomUUID(), subject: `private-roles-subject-${randomUUID()}`, sid: `private-roles-sid-${randomUUID()}` }]));
  for (const person of Object.values(people)) {
    await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person.id]);
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [issuer, person.subject, person.id]);
  }
  await manageOperatorRole(pool, people.owner.id, 'grant', 'platform_owner', 'roles-smoke-owner');
  const open = async (person, extra) => {
    const page = await (await contextFor(await mint(person, 'accesslobby-web', extra))).newPage();
    page.setDefaultTimeout(10000); return page;
  };
  const owner = await open(people.owner, { acr: '2' }), weak = await open(people.owner, { acr: '1' }), helper = await open(people.helper);
  const rolesUrl = `${origin}/admin/people/${people.helper.id}/roles`;
  const lastDay = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const stored = async () => (await pool.query('SELECT role,expires_at,revoked_at IS NOT NULL AS revoked FROM platform_operator_roles WHERE person_id=$1', [people.helper.id])).rows;
  const fits = async (page, name) => {
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflows at ${width}px`);
      if (width !== 320) await page.screenshot({ path: resolve(artifacts, `${name}-${width}.png`), fullPage: true });
    }
  };
  const submit = async (page, button) => {
    await page.getByLabel('Change reference', { exact: true }).fill('roles-smoke-change');
    await page.getByRole('button', { name: button, exact: true }).click();
  };

  await check('an owner previews a role with a last day, then grants exactly that', async () => {
    await owner.goto(`${origin}/admin/operators`);
    await owner.getByLabel('AccessLobby ID of the person', { exact: true }).fill(people.helper.id);
    await owner.getByRole('button', { name: 'Open roles', exact: true }).click();
    await owner.waitForURL(rolesUrl);
    await owner.getByText('This person has no operator role.', { exact: true }).waitFor();
    await owner.getByLabel('Role', { exact: true }).selectOption('identity_operator');
    await owner.getByLabel('Last day (optional)', { exact: true }).fill(lastDay);
    await owner.getByRole('button', { name: 'Preview change', exact: true }).click();
    await owner.getByRole('heading', { name: 'Grant Identity operator', exact: true }).waitFor();
    await owner.getByText('End a person’s app sessions', { exact: true }).waitFor();
    assert.deepEqual(await stored(), [], 'the preview saved something');
    await owner.getByText(/^Has the role until the end of /).waitFor();
    await fits(owner, 'role-preview');
    await submit(owner, 'Grant role');
    await owner.waitForURL(`${rolesUrl}?notice=granted`);
    const [grant] = await stored();
    assert.equal(grant.role, 'identity_operator'); assert.equal(new Date(grant.expires_at.getTime() - 1).toISOString().slice(0, 10), lastDay);
    noPrivateValues(await owner.content()); await fits(owner, 'role-list');
    assert.equal((await helper.goto(`${origin}/admin/people`)).status(), 200);
    await helper.getByRole('heading', { name: 'People', exact: true }).waitFor();
  });

  await check('a preview overtaken by another change, or sent without a second step, saves nothing', async () => {
    const preview = `${rolesUrl}?operation=grant&role=identity_operator`;
    await owner.goto(preview);
    await owner.getByRole('heading', { name: 'Change when Identity operator ends', exact: true }).waitFor();
    await manageOperatorRole(pool, people.helper.id, 'grant', 'support_reader', 'roles-smoke-meanwhile');
    await submit(owner, 'Save end date');
    await owner.getByText('Something changed after you opened the preview.', { exact: false }).waitFor();
    await owner.getByRole('heading', { name: 'Change when Identity operator ends', exact: true }).waitFor();
    await weak.goto(preview); await submit(weak, 'Save end date');
    await weak.waitForURL(`${rolesUrl}?notice=operator_step_up_required`);
    assert.match(await weak.getByRole('link', { name: 'Verify access', exact: true }).getAttribute('href'), new RegExp(encodeURIComponent(new URL(rolesUrl).pathname)));
    assert((await stored()).find(row => row.role === 'identity_operator').expires_at, 'the end date was changed');
  });

  await check('a role past its last day stops at the next request, and the owner role offers no end or self-change', async () => {
    await manageOperatorRole(pool, people.helper.id, 'revoke', 'support_reader', 'roles-smoke-meanwhile');
    await pool.query("UPDATE platform_operator_roles SET expires_at=clock_timestamp() WHERE person_id=$1 AND role='identity_operator'", [people.helper.id]);
    await helper.goto(`${origin}/admin/people`);
    await helper.getByRole('heading', { name: 'Operator access required', exact: true }).waitFor();
    await owner.goto(`${origin}/admin/operators?q=${people.helper.id}&state=ended`);
    await owner.getByText('Identity operator · Ended', { exact: true }).waitFor();
    await owner.goto(`${rolesUrl}?operation=grant&role=platform_owner&lastDay=${lastDay}`);
    assert.equal(await owner.getByRole('button', { name: 'Grant role', exact: true }).count(), 0);
    await owner.goto(`${origin}/admin/people/${people.owner.id}/roles`);
    await owner.getByText('You cannot change your own roles.', { exact: false }).waitFor();
    assert.equal(await owner.getByRole('button', { name: 'Preview change', exact: true }).count(), 0);
  });
}
