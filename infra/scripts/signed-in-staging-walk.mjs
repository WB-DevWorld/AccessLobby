#!/usr/bin/env node
/** JRN-001. A signed-in walk on staging with two stored test accounts, started by hand
 * from .github/workflows/signed-in-staging-walk.yml. Never production.
 *
 * The first account is only looked at. The second one is changed and put back: its
 * two-step sign-in goes on and off again. It keeps one test organization, because an
 * organization can't be deleted. With WALK_LOAD=true, both also open pages like ten
 * people do, for one minute: only in a turn agreed with the teams that share the server.
 * The log names steps only. Runbook: docs/runbooks/signed-in-journeys.md. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { enterCode, enterPassword, removeAuthenticator, setUpAuthenticator } from './journey-person.mjs';

const staging = 'https://staging.accesslobby.com', origin = process.env.WALK_ORIGIN ?? staging;
assert(origin === staging || origin === 'http://localhost:3000', 'This walk is for staging or a local copy only');
const minutes = Number(process.env.WALK_RENEWAL_MINUTES ?? 16), load = process.env.WALK_LOAD === 'true',
  // Set to false for an account that is removed afterwards.
  organization = process.env.WALK_ORGANIZATION !== 'false', organizationName = 'AccessLobby journey test';
const pages = ['/account', '/apps', '/apps/connected', '/identity', '/security', '/security/history', '/contexts', '/directory'];
const output = resolve(dirname(fileURLToPath(import.meta.url)), '../../artifacts/signed-in-staging-walk');
const report = { contract: 'accesslobby.signed-in-staging-walk.v1', at: new Date().toISOString(), origin, passed: false, steps: [] };

const account = name => ({ name, email: process.env[`WALK_${name}_USERNAME`], password: process.env[`WALK_${name}_PASSWORD`] });
const ordinary = account('ORDINARY'), changing = account('CHANGING');
let browser, authenticatorOn = false;

async function step(name, work) {
  const began = Date.now();
  let passed = false;
  try { await work(); passed = true; }
  // A browser error can hold an address or what was typed, so the log gets its first words only.
  catch (error) { throw new Error(`${name}: ${error.name === 'AssertionError' ? error.message.split('\n')[0] : error.name}`); }
  finally { report.steps.push({ name, passed, ms: Date.now() - began }); console.info(`${passed ? 'ok' : 'not ok'} - ${name} (${Date.now() - began} ms)`); }
}
const at = (page, path) => page.waitForURL(url => url.origin === origin && url.pathname === path);
const says = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor();
async function newPage(person, context) {
  person.page = await context.newPage();
  person.page.setDefaultTimeout(20_000);
  // From its second day an account without two-step sign-in is reminded of it, over the page.
  await person.page.addLocatorHandler(person.page.locator('.two-step-dialog[open]'), async () => {
    report.reminderSeen = true;
    await person.page.getByRole('button', { name: 'Remind me later' }).click();
  });
}
async function begin(person, viewport) {
  await newPage(person, await browser.newContext({ viewport, reducedMotion: 'reduce', serviceWorkers: 'block' }));
  await person.page.goto(`${origin}/auth/login?returnTo=/account`);
  await enterPassword(person);
  await at(person.page, '/account');
}
async function openPage(person, path) {
  const response = await person.page.goto(origin + path);
  assert.equal(response.status(), 200, `${path} answers 200`);
  await at(person.page, path);
  await person.page.locator('h1').filter({ visible: true }).first().waitFor();
  // The rest of the page can still be arriving. A missing part would read as "there is none".
  await person.page.waitForLoadState('networkidle');
  assert.doesNotMatch(await person.page.locator('body').innerText(), /could not be (checked|loaded|confirmed)|cannot be checked|Sign in to continue/, `${path} is complete`);
}
async function signOutEverywhere(person) {
  await person.page.goto(`${origin}/sign-out`);
  await person.page.getByRole('button', { name: 'Sign out of AccessLobby and supported apps' }).click();
  await person.page.locator('#kc-logout').click();
  await at(person.page, '/');
  await person.page.goto(`${origin}/account`);
  await says(person.page, 'Sign in to continue');
}

/** Ten people who each open a page every three seconds. Slower than the limits each account has (docs/runbooks/request-budgets.md). */
async function tenPeople() {
  const times = [], statuses = {}, end = Date.now() + 60_000;
  await Promise.all(Array.from({ length: 10 }, async (_, n) => {
    const context = [ordinary, changing][n % 2].page.context();
    for (let turn = n; Date.now() < end; turn++) {
      const began = Date.now();
      const status = await context.request.get(origin + pages[turn % pages.length], { maxRedirects: 0, timeout: 20_000 }).then(async answer => {
        // Reading the whole page is part of what a person waits for.
        const text = await answer.text();
        return answer.status() === 200 && /could not be (checked|loaded|confirmed)|Sign in to continue/.test(text) ? 'incomplete' : answer.status();
      }).catch(() => 'failed');
      statuses[status] = (statuses[status] ?? 0) + 1; times.push(Date.now() - began);
      await new Promise(done => setTimeout(done, Math.max(0, 3000 - (Date.now() - began))));
    }
  }));
  times.sort((a, b) => a - b);
  report.load = { pages: times.length, p50: times[Math.floor(times.length * .5)], p95: times[Math.floor(times.length * .95)], max: times.at(-1), statuses };
  console.info(`   ${JSON.stringify(report.load)}`);
  assert.deepEqual(Object.keys(statuses), ['200'], 'every page is complete under load');
}

try {
  for (const person of [ordinary, changing]) assert(person.email && person.password, `The ${person.name.toLowerCase()} test account is not stored yet`);
  assert.notEqual(ordinary.email, changing.email, 'Two different test accounts are needed');
  browser = await chromium.launch({ executablePath: process.env.UI_BROWSER_EXECUTABLE || undefined });
  await step('the ordinary account signs in with a password', () => begin(ordinary, { width: 390, height: 844 }));
  await step(`it opens ${pages.length} pages`, async () => { for (const path of pages) await openPage(ordinary, path); });
  await step('the second account signs in with a password', () => begin(changing, { width: 1280, height: 900 }));
  if (organization) await step('it has its test organization, and chooses it', async () => {
    const { page } = changing;
    await openPage(changing, '/contexts');
    if (!await page.getByText(organizationName).filter({ visible: true }).count()) {
      await page.fill('#organization-name', organizationName);
      await page.getByRole('button', { name: 'Create organization' }).click();
      await page.waitForURL(url => /^\/organizations\/[0-9a-f-]{36}$/.test(url.pathname));
      await openPage(changing, '/contexts');
    }
    if (!await page.getByText(`Selected in AccessLobby: ${organizationName}`).filter({ visible: true }).count()) await page.getByRole('button', { name: 'Select organization' }).first().click();
    await says(page, `Selected in AccessLobby: ${organizationName}`);
  });
  if (load) await step('both open pages like ten people, for one minute', tenPeople);
  if (minutes > 0) await step(`after ${minutes} minutes, a page renews the sign-in and a refused form keeps what was typed`, async () => {
    const { page } = changing, typed = 'Typed before the sign-in ended';
    await openPage(changing, '/contexts');
    await page.fill('#organization-name', typed);
    await page.waitForTimeout(minutes * 60_000);
    await openPage(ordinary, '/apps');
    await page.getByRole('button', { name: 'Create organization' }).click();
    await says(page, 'Your change was not saved');
    await page.getByRole('link', { name: /^Sign in and return to/ }).click();
    await at(page, '/contexts');
    await says(page, 'What you typed is back');
    assert.equal(await page.inputValue('#organization-name'), typed);
    // It is not sent again: an organization can't be deleted.
    await page.fill('#organization-name', '');
  });
  await step('the second account turns two-step sign-in on', async () => {
    // A new tab: the emptied form would ask before the page is left.
    const { page: before } = changing;
    await newPage(changing, before.context());
    await before.close();
    await changing.page.goto(`${origin}/security`);
    await changing.page.locator('a[href*="action=add-authenticator-app"]').filter({ visible: true }).first().click();
    authenticatorOn = true;
    await setUpAuthenticator(changing);
    await at(changing.page, '/security');
  });
  await step('it signs out everywhere, and in again with a password and a code', async () => {
    await signOutEverywhere(changing);
    await changing.page.goto(`${origin}/auth/login?returnTo=/account`);
    await enterPassword(changing); await enterCode(changing);
    await at(changing.page, '/account');
  });
  await step('it turns two-step sign-in off again', async () => { await removeAuthenticator(changing, origin); authenticatorOn = false; });
  await step('both sign out everywhere', async () => { await signOutEverywhere(ordinary); await signOutEverywhere(changing); });
  report.passed = true;
} catch (error) {
  process.exitCode = 1;
  console.error(`not ok - ${error.message}`);
  // Left on, the next run could not sign in, because the authenticator's secret was only in this run.
  if (authenticatorOn && changing.secret) await removeAuthenticator(changing, origin).then(() => console.info('two-step sign-in is off again'),
    () => console.error('Two-step sign-in may still be on for the second account: an operator has to remove it before the next run'));
} finally {
  await browser?.close();
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
