#!/usr/bin/env node
/** Signed-in journeys with a real Keycloak (JRN-001). People sign up, confirm their
 * email address, sign in, use the website and sign out, in a real browser, against
 * the real API, activation worker, database and sign-in service. No signed cookie or
 * token is made up here, unlike the page checks in ui-browser-smoke.mjs and
 * operator-console-smoke.mjs.
 *
 * CI, or SIGNED_IN_JOURNEYS_LOCAL=1 on a disposable local copy: docs/runbooks/signed-in-journeys.md.
 * The report names steps only: never an address, password, code, token or link. */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { enterCode, enterPassword, setUpAuthenticator } from './journey-person.mjs';
import { apiOrigin, origin, root, startStack } from './journey-stack.mjs';

const output = resolve(root, 'artifacts/signed-in-journeys');
const report = { contract: 'accesslobby.signed-in-journeys.v1', source: process.env.GITHUB_SHA ?? 'local', at: new Date().toISOString(), passed: false, steps: [] };
const tag = randomBytes(4).toString('hex'), b64url = bytes => Buffer.from(bytes).toString('base64url');
const appOrigin = `https://desk-${tag}.example.test`, appName = `Lending desk ${tag}`, clientId = `lending-desk-${tag}`, organizationName = `Osu Library ${tag}`;
let stack, browser, current, website;

async function step(name, page, work) {
  const began = Date.now();
  current = { name, page };
  try { await work(); } catch (error) { report.steps.push({ name, passed: false, ms: Date.now() - began }); throw error; }
  report.steps.push({ name, passed: true, ms: Date.now() - began });
  console.info(`ok - ${name} (${Date.now() - began} ms)`);
}
const heading = (page, name) => page.getByRole('heading', { name, exact: typeof name === 'string' }).first().waitFor();
/** A page that is still arriving briefly holds a hidden copy of its text. */
const says = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor();
const at = (page, path) => page.waitForURL(url => url.origin === origin && url.pathname === path);
/** Presses a button and answers the page's own "are you sure" dialog. */
async function confirm(page, name) {
  await page.getByRole('button', { name, exact: true }).first().click();
  await page.locator('dialog[open] button.button-primary, dialog[open] button.button-danger').first().click();
}

async function newPerson(name, viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return { name, email: `${name.toLowerCase()}-${tag}@example.test`, password: b64url(randomBytes(18)), context, page };
}

/** The newest link of one kind in a message to this person. */
async function mailedLink(person, pattern) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const mail = stack.mails.findLast(text => text.includes(person.email));
    const link = mail?.replaceAll('=\r\n', '').replaceAll('=3D', '=').match(pattern);
    if (link) { stack.mails.splice(stack.mails.indexOf(mail), 1); return link[0].replaceAll('&amp;', '&'); }
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error('no message arrived');
}

async function signUp(person, startAt = '/') {
  const { page } = person;
  await page.goto(origin + startAt);
  await page.getByRole('link', { name: /^Create (account|one)/ }).first().click();
  await page.fill('#email', person.email);
  await page.fill('#firstName', person.name);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.goto(await mailedLink(person, /https?:\/\/[^\s"<>]*\/login-actions\/action-token[^\s"<>]*/));
  await page.fill('#password-new', person.password);
  await page.fill('#password-confirm', person.password);
  await page.locator('#kc-passwd-update-form [type="submit"]').first().click();
}

/** What a connected app does: its own sign-in with PKCE, then the entry question to the API. */
async function openApp(person) {
  const { page } = person, verifier = b64url(randomBytes(32)), state = b64url(randomBytes(16)), url = new URL(`${stack.issuer}/protocol/openid-connect/auth`);
  for (const [name, value] of Object.entries({ client_id: clientId, redirect_uri: `${appOrigin}/callback`, response_type: 'code', scope: 'openid profile email', state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' })) url.searchParams.set(name, value);
  // The person is signed in already, so the sign-in service sends the browser straight back. The app has no server here to receive it.
  const answer = await page.request.get(url.href, { maxRedirects: 0 });
  assert.equal(answer.status(), 302, 'an open sign-in reaches the app without a page');
  const back = new URL(answer.headers().location);
  assert.equal(`${back.origin}${back.pathname}`, `${appOrigin}/callback`);
  assert.equal(back.searchParams.get('state'), state);
  const response = await fetch(`${stack.issuer}/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code',
    client_id: clientId, code: back.searchParams.get('code'), redirect_uri: `${appOrigin}/callback`, code_verifier: verifier }) });
  assert.equal(response.status, 200, 'the app gets a token');
  const { access_token: token } = await response.json();
  return Object.assign(await appAnswer(token), { token });
}
const appAnswer = token => fetch(`${apiOrigin}/v1/application-entry`, { headers: { authorization: `Bearer ${token}` } });

try {
  stack = await startStack();
  browser = await chromium.launch({ executablePath: process.env.UI_BROWSER_EXECUTABLE || undefined });
  const ama = await newPerson('Ama'), kofi = await newPerson('Kofi', { width: 1280, height: 900 }), efua = await newPerson('Efua', { width: 1280, height: 900 });
  let organizationPath, appPath, applicationId, invitation;

  await step('sign up, confirm the email address and choose a password', ama.page, async () => {
    await signUp(ama);
    await at(ama.page, '/account');
    await heading(ama.page, 'Hello, Ama');
  });
  await step('sign out of this app only, and return without a password', ama.page, async () => {
    await ama.page.goto(`${origin}/sign-out`);
    await ama.page.getByRole('button', { name: 'Sign out of this app' }).click();
    await at(ama.page, '/');
    await ama.page.goto(`${origin}/auth/login?returnTo=/identity`);
    await at(ama.page, '/identity');
  });
  await step('create an organization and invite a colleague by email address', ama.page, async () => {
    const { page } = ama;
    await page.goto(`${origin}/contexts`);
    await page.fill('#organization-name', organizationName);
    await page.getByRole('button', { name: 'Create organization' }).click();
    await page.waitForURL(url => /^\/organizations\/[0-9a-f-]{36}$/.test(url.pathname));
    organizationPath = new URL(page.url()).pathname;
    await page.fill('#email-invite-address', kofi.email);
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    invitation = await page.getByRole('link', { name: 'Invitation link' }).getAttribute('href');
  });
  await step('open an invitation, sign up for it and join', kofi.page, async () => {
    const { page } = kofi;
    await signUp(kofi, new URL(invitation).pathname);
    await at(page, new URL(invitation).pathname);
    await page.getByRole('checkbox').first().check();
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await page.getByRole('link', { name: 'View your organizations' }).click();
    await heading(page, organizationName);
  });
  await step('register an app for the organization and prove its address', ama.page, async () => {
    const { page } = ama;
    await page.goto(`${origin}/apps/manage`);
    await page.getByRole('radio', { name: organizationName }).check();
    await page.fill('#app-name', appName);
    await page.fill('#app-description', 'Lend and return books at the library.');
    await page.fill('#app-client', clientId);
    await page.fill('#app-callback', `${appOrigin}/callback`);
    await page.fill('#app-logout', `${appOrigin}/`);
    await page.getByRole('button', { name: 'Save app request' }).click();
    await says(page, 'Request saved.');
    await page.goto(await page.locator('.surface-card', { hasText: appName }).getByRole('link', { name: 'Manage request and progress' }).getAttribute('href').then(href => origin + href));
    appPath = new URL(page.url()).pathname; applicationId = appPath.split('/').at(-1);
    await page.locator('#domain-verification code').nth(1).filter({ visible: true }).waitFor();
    const [host, value] = await page.locator('#domain-verification code').allInnerTexts();
    await page.getByRole('button', { name: 'Verify DNS record' }).click();
    await says(page, 'We could not find the DNS record yet.');
    stack.dnsRecords.set(host.toLowerCase(), value);
    await page.goto(origin + appPath);
    await page.getByRole('button', { name: 'Verify DNS record' }).click();
    await says(page, 'Web address proven.');
  });
  await step('an ordinary person cannot open the operator console', kofi.page, async () => {
    const { page } = kofi;
    await page.goto(`${origin}/admin`);
    await page.waitForLoadState('networkidle');
    assert.equal(await page.getByRole('link', { name: 'Applications' }).count(), 0);
  });
  await step('a new operator sets up an authenticator app before the console opens', efua.page, async () => {
    const { page } = efua;
    await signUp(efua);
    await at(page, '/account');
    const id = await page.getByText(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/).filter({ visible: true }).first().innerText();
    for (const role of ['support_reader', 'application_reviewer', 'application_operator']) await stack.grantRole(id, role);
    await page.goto(`${origin}/admin`);
    await heading(page, 'Set up a second sign-in step');
    await page.getByRole('link', { name: /^Authenticator app/ }).click();
    await setUpAuthenticator(efua);
    await at(page, '/admin');
  });
  await step('an operator reviews the app and queues its activation', efua.page, async () => {
    const { page } = efua;
    await page.goto(`${origin}/admin/applications/${applicationId}`);
    await page.fill('#review-reference', `journeys-${tag}`);
    await confirm(page, 'Approve first-party review');
    await page.goto(`${origin}/admin/activations`);
    await page.waitForLoadState('networkidle');
    if (await page.getByRole('button', { name: 'Turn on automatic activation' }).count()) {
      await page.fill('#automation-reference', `journeys-${tag}`);
      await confirm(page, 'Turn on automatic activation');
      await page.getByRole('button', { name: 'Turn off automatic activation' }).waitFor();
    }
    await page.goto(`${origin}/admin/applications/${applicationId}`);
    await confirm(page, 'Queue private activation');
    await page.waitForURL(/\/admin\/activations/);
  });
  await step('the worker switches the app on', ama.page, async () => {
    const { page } = ama;
    for (let attempt = 0; attempt < 30; attempt++) {
      await page.goto(origin + appPath);
      if (await page.getByText('Your app is on.').filter({ visible: true }).count()) return;
      await new Promise(done => setTimeout(done, 1000));
    }
    throw new Error('the app was not switched on within 30 seconds');
  });
  await step('the app refuses a person without an entry, who then asks for access', kofi.page, async () => {
    const { page } = kofi;
    assert.equal((await openApp(kofi)).status, 403);
    await page.goto(`${origin}/apps/enter/${clientId}`);
    await page.fill('#entry-name', kofi.name);
    await page.getByRole('button', { name: 'Ask for access' }).click();
    await says(page, 'Waiting for an answer');
  });
  await step('the app’s manager lets that person in, and the app opens', kofi.page, async () => {
    await ama.page.goto(`${origin}${appPath}/grants`);
    await confirm(ama.page, `Let ${kofi.name} in`);
    await ama.page.getByRole('button', { name: /^Revoke entry for/ }).waitFor();
    const answer = await openApp(kofi);
    assert.equal(answer.status, 200);
    kofi.appToken = answer.token;
  });
  await step('on the way from the app, create an organization, share it and get the way back', kofi.page, async () => {
    const { page } = kofi, name = `Tema Readers ${tag}`, choicePage = `/apps/connected/${clientId}/organization`;
    const shared = async () => (await fetch(`${apiOrigin}/v1/my-organizations`, { headers: { authorization: `Bearer ${kofi.appToken}`,
      'x-accesslobby-memberships-contract': 'accesslobby.memberships.v0.3' } })).json();
    // What every app does when a person arrives. AccessLobby then knows that the person uses the app.
    assert.equal((await fetch(`${apiOrigin}/v1/me`, { headers: { authorization: `Bearer ${kofi.appToken}` } })).status, 200);
    assert.equal((await shared()).choice.state, 'not_chosen');
    await page.goto(`${origin}${choicePage}?type=cooperative`);
    // A page that is still arriving briefly holds a second, hidden copy.
    await page.waitForLoadState('networkidle');
    await page.locator('summary').filter({ hasText: 'Create a new organization', visible: true }).click();
    assert.equal(await page.inputValue('#organization-create-type'), 'cooperative', 'the app suggested the type');
    await page.fill('#organization-name', name);
    await page.getByRole('button', { name: 'Create organization' }).click();
    await page.waitForURL(url => url.pathname === choicePage && url.searchParams.has('created'));
    assert.equal(await page.getByRole('radio', { name }).isChecked(), true);
    assert.equal((await shared()).choice.state, 'not_chosen', 'creating shares nothing');
    await page.getByRole('button', { name: 'Save choice' }).click();
    await page.waitForURL(url => url.searchParams.get('notice') === 'saved');
    assert.equal(await page.getByRole('link', { name: `Return to ${appName}` }).getAttribute('href'), `${appOrigin}/`);
    const { choice, organizations } = await shared();
    assert.deepEqual([choice.state, organizations.map(item => [item.name, item.role, item.organizationType])], ['chosen', [[name, 'owner', 'cooperative']]]);
  });
  await step('turn on two-step sign-in from the security page', kofi.page, async () => {
    const { page } = kofi;
    await page.goto(`${origin}/security`);
    await page.locator('a[href*="action=add-authenticator-app"]').filter({ visible: true }).first().click();
    await setUpAuthenticator(kofi);
    await at(page, '/security');
  });
  await step('sign out everywhere: the website and the app both end', kofi.page, async () => {
    const { page } = kofi;
    await page.goto(`${origin}/sign-out`);
    await page.getByRole('button', { name: 'Sign out of AccessLobby and supported apps' }).click();
    await page.locator('#kc-logout').click();
    await page.waitForURL(url => url.origin === origin);
    assert.equal((await appAnswer(kofi.appToken)).status, 401, 'the app’s sign-in ended too');
    await page.goto(`${origin}/auth/login?returnTo=/account`);
    await page.waitForSelector('#password');
  });
  await step('sign in again with a password and a code', kofi.page, async () => {
    await enterPassword(kofi);
    await enterCode(kofi);
    await at(kofi.page, '/account');
  });
  // The website's sign-in lasts 15 minutes. The same renewal is seen sooner with a shorter life for the website only.
  website = await stack.admin(`/clients/${stack.webClient}`);
  await stack.admin(`/clients/${stack.webClient}`, 'PUT', { ...website, attributes: { ...website.attributes, 'access.token.lifespan': '8' } });
  await step('after the 15 minutes, a page renews the sign-in without asking', ama.page, async () => {
    const { page } = ama;
    await page.goto(`${origin}/auth/login?returnTo=/contexts`);
    await at(page, '/contexts');
    await page.getByRole('button', { name: 'Select organization' }).click();
    await says(page, `Selected in AccessLobby: ${organizationName}`);
    await page.waitForTimeout(14_000);
    await page.goto(`${origin}/contexts`);
    await says(page, `Selected in AccessLobby: ${organizationName}`);
    assert.equal(new URL(page.url()).pathname, '/contexts');
  });
  await step('a form sent after the 15 minutes is not saved, and what was typed comes back', ama.page, async () => {
    const { page } = ama;
    await page.goto(origin + organizationPath);
    await page.fill('#email-invite-address', `late-${tag}@example.test`);
    await page.waitForTimeout(14_000);
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    await says(page, 'Your change was not saved');
    await page.getByRole('link', { name: /^Sign in and return to/ }).click();
    await at(page, organizationPath);
    await says(page, 'What you typed is back');
    assert.equal(await page.inputValue('#email-invite-address'), `late-${tag}@example.test`);
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    await page.waitForURL(url => url.pathname !== '/');
    await says(page, `late-${tag}@example.test`);
  });
  report.passed = true;
} catch (error) {
  process.exitCode = 1;
  console.error(`not ok - ${current?.name ?? 'start'}: ${error.stack}`);
  await mkdir(output, { recursive: true });
  await current?.page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  if (current?.page) console.error(current.page.url().split('?')[0], '\n', (await current.page.locator('body').innerText().catch(() => '')).slice(0, 1500));
} finally {
  await browser?.close();
  if (website) await stack.admin(`/clients/${stack.webClient}`, 'PUT', website).catch(error => { console.error(error.message); process.exitCode = 1; });
  await stack?.stop().catch(error => { console.error(error.message); process.exitCode = 1; });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
