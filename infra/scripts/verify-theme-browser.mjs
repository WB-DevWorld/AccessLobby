#!/usr/bin/env node
// Public, credential-free browser qualification for the bundled Keycloak theme.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const base = process.env.IAM_BROWSER_ORIGIN ?? 'http://127.0.0.1:18080';
const output = process.env.IAM_BROWSER_OUTPUT ?? 'artifacts/iam-theme-browser';
const issuer = `${base}/realms/accesslobby-first-party`;
const viewports = [
  { width: 360, height: 640 },
  { width: 390, height: 664 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 412, height: 924 },
  { width: 768, height: 1024 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
];
let captureRetries = 0;
// Headless Chromium sometimes refuses a capture with "Unable to capture
// screenshot" when a page has not produced a frame yet (seen on a fresh
// setContent page in CI). Screenshots are evidence, not assertions: wait for
// two animation frames and retry that exact error up to twice. Any other error,
// or a third refusal, still fails.
async function capture(page, options = {}, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    try { return await page.screenshot(options); }
    catch (error) {
      if (attempt >= attempts || !/Unable to capture screenshot/.test(String(error?.message))) throw error;
      captureRetries++;
      await page.waitForTimeout(250 * attempt);
    }
  }
}
const challenge = 'A'.repeat(43); // PKCE-shaped fixture; no credential or live session.
const authorization = new URL(`${issuer}/protocol/openid-connect/auth`);
for (const [name, value] of Object.entries({
  client_id: 'reference-consumer',
  redirect_uri: 'http://localhost:4000/callback',
  response_type: 'code',
  scope: 'openid',
  code_challenge_method: 'S256',
  code_challenge: challenge,
})) authorization.searchParams.set(name, value);

function requireTrue(condition, message) {
  if (!condition) throw new Error(message);
}

async function inspectKeyboardLogin(page) {
  const form = page.locator('#kc-form-login');
  for (const [id, hint] of [['username', 'username'], ['password', 'current-password']]) {
    const field = form.locator(`#${id}`);
    requireTrue(await field.evaluate(input => Array.from(input.labels ?? []).some(label => label.textContent.trim())),
      `login: missing label for ${id}`);
    requireTrue((await field.getAttribute('autocomplete') ?? '').split(/\s+/).includes(hint),
      `login: missing password manager hint for ${id}`);
  }

  const button = form.locator('[type="submit"]');
  for (let step = 0; step < 20; step++) {
    await page.keyboard.press('Tab');
    if (await button.evaluate(element => element.matches(':focus-visible'))) {
      const ring = await button.evaluate(element => {
        const style = getComputedStyle(element);
        return { width: parseFloat(style.outlineWidth), style: style.outlineStyle, color: style.outlineColor };
      });
      requireTrue(ring.width >= 2 && ring.style === 'solid' && ring.color.startsWith('rgb('),
        'login: submit button needs a solid, opaque keyboard focus indicator');
      return ring;
    }
  }
  throw new Error('login: submit button could not be reached with the keyboard');
}

async function inspect(page, kind, colorScheme, viewport) {
  const heading = kind === 'login' ? 'Sign in to AccessLobby' : 'Create your AccessLobby account';
  const body = await page.locator('body').innerText();
  requireTrue(body.includes(heading), `${kind}: missing AccessLobby heading`);
  requireTrue(!body.toUpperCase().includes('ACCESSLOBBY-FIRST-PARTY'), `${kind}: technical realm heading shown`);
  const controls = await page.evaluate((scheme) => {
    const form = document.querySelector('#kc-form-login, #kc-register-form');
    const primary = form?.querySelector('input[type="submit"], button[type="submit"]');
    const rect = primary?.getBoundingClientRect();
    const css = getComputedStyle(document.documentElement);
    return {
      width: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      primary: rect && { left: rect.left, right: rect.right, width: rect.width, height: rect.height },
      enabled: primary && !primary.disabled,
      fields: form?.querySelectorAll('input:not([type="hidden"]):not([type="submit"])').length ?? 0,
      schemeMatches: matchMedia(`(prefers-color-scheme: ${scheme})`).matches,
      ink: css.getPropertyValue('--al-ink').trim(),
      surface: css.getPropertyValue('--al-surface').trim(),
    };
  }, colorScheme);
  requireTrue(controls.documentWidth <= viewport.width + 1 && controls.bodyWidth <= viewport.width + 1,
    `${kind}: horizontal overflow at ${viewport.width}px (${controls.documentWidth}/${controls.bodyWidth})`);
  requireTrue(controls.fields >= (kind === 'login' ? 2 : 3), `${kind}: form fields unavailable`);
  requireTrue(controls.enabled && controls.primary?.height >= 44 && controls.primary.width >= 44,
    `${kind}: primary control is missing or too small`);
  requireTrue(controls.primary.left >= -1 && controls.primary.right <= viewport.width + 1,
    `${kind}: primary control is clipped`);
  requireTrue(controls.schemeMatches && controls.ink && controls.surface,
    `${kind}: ${colorScheme} theme did not load`);
  // Phones show less than the full screen under the address bar, so these sizes are the visible part.
  if (viewport.width <= 480) {
    const phone = await page.evaluate(() => {
      const fields = [...document.querySelectorAll('input[type="text"], input[type="email"], input[type="password"]')].filter(field => field.offsetParent);
      const primary = document.querySelector('#kc-form-login, #kc-register-form').querySelector('input[type="submit"], button[type="submit"]');
      return { text: Math.min(...fields.map(field => parseFloat(getComputedStyle(field).fontSize))),
        height: Math.min(...fields.map(field => field.parentElement.closest('.pf-v5-c-form-control').getBoundingClientRect().height)),
        primaryBottom: primary.getBoundingClientRect().bottom + scrollY, pageHeight: document.documentElement.scrollHeight };
    });
    requireTrue(phone.text >= 16, `${kind}: typed text under 16 px makes iOS zoom the page (${phone.text})`);
    requireTrue(phone.height >= 44, `${kind}: a field is under 44 px (${phone.height})`);
    requireTrue(phone.primaryBottom <= viewport.height, `${kind}: the main button is below the first screen (${phone.primaryBottom})`);
    if (kind === 'login') requireTrue(phone.pageHeight <= viewport.height, `login: the page scrolls (${phone.pageHeight})`);
  }
  return { overflow: false, primaryHeight: Math.round(controls.primary.height),
    ink: controls.ink, surface: controls.surface };
}

async function main() {
  await mkdir(output, { recursive: true });
  const report = { source: 'local branded IAM image', browser: 'Chromium', checks: [], passed: false };
  const browser = await chromium.launch({ headless: true });
  try {
    for (const colorScheme of ['light', 'dark']) {
      for (const viewport of viewports) {
        const context = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce', deviceScaleFactor: 1 });
        try {
          for (const kind of ['login', 'registration']) {
            const page = await context.newPage();
            const url = new URL(authorization);
            if (kind === 'registration') url.searchParams.set('prompt', 'create');
            const entry = { kind, colorScheme, viewport, passed: false };
            report.checks.push(entry);
            try {
              const response = await page.goto(url.href, { waitUntil: 'networkidle', timeout: 30_000 });
              requireTrue(response?.status() === 200, `${kind}: unexpected HTTP status ${response?.status()}`);
              await page.evaluate(async () => { await document.fonts.ready; });
              const inspected = await inspect(page, kind === 'registration' ? 'registration' : 'login', colorScheme, viewport);
              Object.assign(entry, inspected);
              await capture(page, { path: join(output, `${kind}-${viewport.width}x${viewport.height}-${colorScheme}.png`), fullPage: true });
              if (kind === 'login' && viewport.width === 390) {
                entry.keyboardFocus = await inspectKeyboardLogin(page);
              }
              entry.passed = true;
            } catch (error) {
              entry.reason = error instanceof Error ? error.message : 'browser check failed';
            } finally {
              await page.close();
            }
          }
        } finally {
          await context.close();
        }
      }
    }

    // The app a person came from leads, including a long name, dark mode and forced colours (ADR 029).
    // named-app has a logo; long-name-app has none and must leave no gap or broken image (ADR 030).
    const apps = { 'named-app': "Ama's Shop",
      'long-name-app': 'Greater Accra Regional Wholesale Hardware and Building Supplies Cooperative Members Portal' };
    const drawing = await browser.newPage({ viewport: { width: 256, height: 128 } });
    await drawing.setContent('<body style="margin:0;background:#0b6e4f;color:#fff;font:bold 64px sans-serif;display:grid;place-items:center;height:128px">ama</body>');
    const logo = await capture(drawing);
    await drawing.close();
    for (const [clientId, name] of Object.entries(apps)) {
      for (const [width, height, colorScheme, forcedColors] of [[360, 800, 'light', 'none'], [360, 800, 'dark', 'none'],
        [390, 844, 'light', 'active'], [1366, 768, 'light', 'none'], [1366, 768, 'dark', 'none']]) {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme, forcedColors, reducedMotion: 'reduce' });
        await context.route('http://127.0.0.1:18101/app-logo/*', route => route.request().url().endsWith('/named-app')
          ? route.fulfill({ contentType: 'image/png', body: logo }) : route.fulfill({ status: 404 }));
        try {
          for (const kind of ['login', 'registration']) {
            const page = await context.newPage();
            const entry = { kind: `${clientId}-${kind}`, colorScheme, forcedColors, viewport: { width, height }, passed: false };
            report.checks.push(entry);
            try {
              const url = new URL(authorization);
              url.searchParams.set('client_id', clientId);
              if (kind === 'registration') url.searchParams.set('prompt', 'create');
              const response = await page.goto(url.href, { waitUntil: 'networkidle', timeout: 30_000 });
              requireTrue(response?.status() === 200, `${entry.kind}: unexpected HTTP status`);
              const shown = await page.evaluate(() => ({ name: document.querySelector('#al-app-name')?.innerText,
                note: document.querySelector('#al-app-note')?.innerText, emailNote: document.querySelector('#al-email-note')?.innerText,
                logoWidth: document.querySelector('#al-app-logo')?.naturalWidth ?? null, heading: document.querySelector('#kc-page-title')?.innerText,
                title: document.title, width: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
                firstField: document.querySelector('#kc-form-login input:not([type="hidden"]), #kc-register-form input:not([type="hidden"])')
                  ?.getBoundingClientRect().bottom }));
              await capture(page, { path: join(output, `${entry.kind}-${width}-${colorScheme}${forcedColors === 'active' ? '-forced' : ''}.png`), fullPage: true });
              requireTrue(shown.name === name && shown.title.startsWith(name), `${entry.kind}: app name does not lead`);
              requireTrue(shown.note === 'Secure sign-in by AccessLobby', `${entry.kind}: AccessLobby is not named`);
              requireTrue(shown.emailNote?.includes('AccessLobby will email you') && shown.emailNote.includes(name), `${entry.kind}: email sender note is missing`);
              requireTrue(shown.logoWidth === (clientId === 'named-app' ? 256 : null), `${entry.kind}: wrong logo state`);
              requireTrue(shown.heading === (kind === 'login' ? `Sign in to ${name}` : `Create an account to use ${name}`), `${entry.kind}: wrong heading`);
              requireTrue(shown.width <= width + 1, `${entry.kind}: horizontal overflow`);
              requireTrue(shown.firstField <= height, `${entry.kind}: the first field is below the first screen`);
              entry.passed = true;
            } catch (error) {
              entry.reason = error instanceof Error ? error.message : 'named app check failed';
            } finally {
              await page.close();
            }
          }
        } finally {
          await context.close();
        }
      }
    }

    // ADR 033: the Register link follows the gateway's sign-up answer for this client. Keycloak here has no
    // gateway, so the browser answers /accesslobby/sign-up: 403 hides the link, 204 or a failure keeps it.
    for (const [answer, hidden] of [[403, true], [204, false], ['abort', false]]) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
      const asked = [];
      await context.route('**/accesslobby/sign-up*', route => { asked.push(new URL(route.request().url()).searchParams.get('client_id'));
        return answer === 'abort' ? route.abort() : route.fulfill({ status: answer, body: '' }); });
      const entry = { kind: `register-link-${answer}`, passed: false };
      report.checks.push(entry);
      const page = await context.newPage();
      try {
        const url = new URL(authorization);
        url.searchParams.set('client_id', 'named-app');
        const response = await page.goto(url.href, { waitUntil: 'networkidle', timeout: 30_000 });
        requireTrue(response?.status() === 200, `${entry.kind}: unexpected HTTP status`);
        const shown = await page.evaluate(() => { const box = document.querySelector('#kc-registration-container');
          return { link: !!box?.querySelector('a[href*="registration"]'), text: box?.innerText ?? '' }; });
        requireTrue(asked.length === 1 && asked[0] === 'named-app', `${entry.kind}: sign-up status not asked for the page's client`);
        requireTrue(hidden ? !shown.link && shown.text.includes('New accounts are not open here right now') : shown.link,
          `${entry.kind}: Register link state is wrong`);
        await page.screenshot({ path: join(output, `${entry.kind}.png`), fullPage: true });
        entry.passed = true;
      } catch (error) {
        entry.reason = error instanceof Error ? error.message : 'register link check failed';
      } finally {
        await page.close(); await context.close();
      }
    }

    // An unregistered callback is a public error route, safe to exercise without an account.
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
    try {
      const page = await context.newPage();
      const invalid = new URL(authorization);
      invalid.searchParams.set('redirect_uri', 'http://localhost:4000/unregistered');
      const entry = { kind: 'invalid-redirect', passed: false };
      report.checks.push(entry);
      try {
        const response = await page.goto(invalid.href, { waitUntil: 'networkidle', timeout: 30_000 });
        requireTrue(response?.status() === 400, `error: unexpected status ${response?.status()}`);
        const body = await page.locator('body').innerText();
        requireTrue(!body.toUpperCase().includes('ACCESSLOBBY-FIRST-PARTY'), 'error: realm name shown');
        requireTrue(body.includes('We could not complete that request') &&
          body.includes('This sign-in request is not valid. Return to the app and try again.'),
        'error: no user-facing message');
        requireTrue(!body.includes('Invalid parameter:'), 'error: raw parameter name shown');
        // Every error page ends with one next step: back to the app, or the AccessLobby home page.
        const nextStep = page.locator('#backToApplication, #al-error-home');
        requireTrue(await nextStep.count() === 1, 'error: no next-step link');
        const nextBox = await nextStep.boundingBox();
        requireTrue(nextBox !== null && nextBox.height >= 24 && nextBox.width >= 24, 'error: next-step link under 24 px');
        const nextHref = await nextStep.getAttribute('href');
        requireTrue(typeof nextHref === 'string' && /^https?:\/\//.test(nextHref), 'error: next-step link is not an absolute web address');
        entry.nextStep = await nextStep.getAttribute('id');
        await capture(page, { path: join(output, 'invalid-redirect-390x844-light.png'), fullPage: true });
        entry.passed = true;
      } catch (error) {
        entry.reason = error instanceof Error ? error.message : 'error page check failed';
      } finally {
        await page.close();
      }

      // EA-015: rarer refusals say what happened in plain words. No account is used:
      // the username does not exist, so nothing can be locked or signed in.
      const refusals = {
        'unknown-app': async tab => {
          const url = new URL(authorization); url.searchParams.set('client_id', 'not-registered');
          await tab.goto(url.href);
          return ['belongs to an app that AccessLobby does not know'];
        },
        'lost-cookie': async tab => {
          await tab.goto(authorization.href);
          await tab.context().clearCookies();
          await tab.locator('#kc-login').click();
          return ['We lost track of this sign-in'];
        },
        'refused-password': async tab => {
          await tab.goto(authorization.href);
          await tab.locator('#username').fill('nobody-theme-check');
          await tab.locator('#password').fill('not-a-real-password');
          await tab.locator('#kc-login').click();
          await tab.locator('#al-try-note').waitFor();
          return ['The username, email or password is incorrect.', 'sign-in pauses for up to 15 minutes'];
        },
      };
      for (const [kind, open] of Object.entries(refusals)) {
        const own = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
        const refusal = { kind, passed: false };
        report.checks.push(refusal);
        try {
          const tab = await own.newPage();
          const wanted = await open(tab);
          for (const text of wanted) await tab.getByText(text).first().waitFor({ timeout: 10_000 });
          await capture(tab, { path: join(output, `${kind}-390x844-light.png`), fullPage: true });
          refusal.passed = true;
        } catch (error) {
          refusal.reason = error instanceof Error ? error.message : 'refusal check failed';
        } finally {
          await own.close();
        }
      }

      // Without a session Keycloak may redirect or show an info page. Record the outcome;
      // never imply a completed RP-initiated logout or a backchannel notification.
      const logout = await context.newPage();
      const logoutEntry = { kind: 'unauthenticated-logout-entry', passed: false };
      report.checks.push(logoutEntry);
      try {
        const url = new URL(`${issuer}/protocol/openid-connect/logout`);
        url.searchParams.set('client_id', 'reference-consumer');
        const response = await logout.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        logoutEntry.status = response?.status() ?? null;
        requireTrue([200, 302, 303, 400].includes(logoutEntry.status), 'logout: unexpected status');
        if (logoutEntry.status === 200) {
          const body = await logout.locator('body').innerText();
          requireTrue(!body.toUpperCase().includes('ACCESSLOBBY-FIRST-PARTY'), 'logout: technical realm shown');
          requireTrue(body.includes('AccessLobby'), 'logout: missing AccessLobby branding');
          await capture(logout, { path: join(output, 'unauthenticated-logout-390x844-light.png'), fullPage: true });
          logoutEntry.surface = 'branded-page';
        } else {
          logoutEntry.surface = 'no-confirmation-without-session';
        }
        logoutEntry.passed = true;
      } catch (error) {
        logoutEntry.reason = error instanceof Error ? error.message : 'logout entry check failed';
      } finally {
        await logout.close();
      }
    } finally {
      await context.close();
    }

    // Prove that the two responsive color schemes use different product tokens.
    for (const kind of ['login', 'registration']) {
      const light = report.checks.find((entry) => entry.kind === kind && entry.colorScheme === 'light');
      const dark = report.checks.find((entry) => entry.kind === kind && entry.colorScheme === 'dark');
      requireTrue(light?.ink !== dark?.ink && light?.surface !== dark?.surface,
        `${kind}: light and dark tokens are identical`);
    }
    report.passed = report.checks.every((entry) => entry.passed);
    report.captureRetries = captureRetries;
  } finally {
    await browser.close();
    await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  if (!report.passed) throw new Error('Authentication browser qualification failed; see report.json and screenshots');
  console.log(`Authentication browser qualification passed: ${report.checks.length} cases`);
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
