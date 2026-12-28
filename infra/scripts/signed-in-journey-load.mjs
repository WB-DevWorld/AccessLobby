#!/usr/bin/env node
/** JRN-001. The journeys of signed-in-journeys.mjs, made by many people at once
 * against a real sign-in service: sign in with a password, open pages, create an
 * organization, renew the sign-in, sign out everywhere. Loopback only; never
 * point it at staging or production. It measures this machine, so compare runs,
 * not absolute times. signed-in-load.mjs measures single pages with a large
 * database; this one measures what happens around them.
 * Needs the same setting as signed-in-journeys.mjs: docs/runbooks/signed-in-journeys.md. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { origin, root, startStack } from './journey-stack.mjs';

// How many people make the whole journey at the same time, one group after another.
const GROUPS = (process.env.JOURNEY_LOAD_GROUPS ?? '1,10,25,50').split(',').map(Number);
// With ten people at once, 95% of each step must be done within this time.
const BUDGET = { people: 10, p95: Number(process.env.JOURNEY_LOAD_BUDGET_MS ?? 3000) };
assert(GROUPS.every(size => Number.isSafeInteger(size) && size > 0 && size <= 200), 'JOURNEY_LOAD_GROUPS is a list of numbers up to 200');
const output = resolve(root, 'artifacts/signed-in-journey-load'), tag = randomBytes(4).toString('hex'), password = randomBytes(18).toString('base64url');
const pages = ['/account', '/apps', '/contexts', '/security'];
const text = value => value.replaceAll('&amp;', '&');

/** A browser without a screen: keeps cookies per host and follows redirects as a person's own navigation. */
function visitor(email) {
  const jars = new Map();
  async function open(address, { method = 'GET', body } = {}) {
    let url = new URL(address, origin);
    for (let hop = 0; hop < 10; hop++) {
      const jar = jars.get(url.host) ?? new Map(); jars.set(url.host, jar);
      const response = await fetch(url, { method, body, redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { accept: 'text/html',
        'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(method === 'POST' ? { origin: url.origin } : {}) } });
      for (const line of response.headers.getSetCookie()) {
        const [, name, value] = line.match(/^([^=]+)=([^;]*)/);
        if (!value || /;\s*max-age=0/i.test(line)) jar.delete(name); else jar.set(name, value);
      }
      const page = await response.text(), next = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !next) return { status: response.status, url, page };
      url = new URL(next, url); method = 'GET'; body = undefined;
    }
    throw new Error('too many redirects');
  }
  return { email, open };
}
const form = (answer, id) => {
  const tag_ = answer.page.match(new RegExp(`<form[^>]*id="${id}"[^>]*>`))?.[0];
  assert(tag_, `the ${id} form was expected, not ${answer.url.pathname} (${answer.status})`);
  return text(tag_.match(/action="([^"]*)"/)[1]);
};
function arrived(answer, path, notice = '') {
  assert.equal(`${answer.status} ${answer.url.pathname}${/[?&](error|notice)=([a-z_]+)/.exec(answer.url.search)?.[0] ?? ''}`, `200 ${path}${notice}`);
  // A page can answer 200 and still say that a part of it is missing, or that nobody is signed in.
  assert.doesNotMatch(answer.page, /could not be (checked|loaded|confirmed)|cannot be checked|Sign in to continue/);
}

const journey = {
  'Open the sign-in page': async me => { me.signIn = await me.open('/auth/login?returnTo=/account'); form(me.signIn, 'kc-form-login'); },
  'Sign in with a password': async me => arrived(await me.open(form(me.signIn, 'kc-form-login'), { method: 'POST', body: new URLSearchParams({ username: me.email, password, credentialId: '' }) }), '/account'),
  'Open four pages': async me => { for (const path of pages) arrived(await me.open(path), path); },
  'Create an organization': async me => {
    const answer = await me.open('/contexts/action', { method: 'POST', body: new URLSearchParams({ intent: 'create', name: `Load ${tag} ${me.email.split('@')[0]}` }) });
    assert.match(answer.url.pathname, /^\/organizations\/[0-9a-f-]{36}$/); arrived(answer, answer.url.pathname, '?notice=created');
  },
  'Renew the sign-in': async me => arrived(await me.open('/auth/login?intent=renew&returnTo=/apps'), '/apps'),
  'Sign out everywhere': async me => {
    const asked = await me.open('/auth/logout', { method: 'POST', body: new URLSearchParams({ scope: 'all' }) });
    const address = asked.page.match(/<form[^>]*action="([^"]*logout-confirm[^"]*)"/)?.[1], code = asked.page.match(/name="session_code" value="([^"]*)"/)?.[1];
    assert(address && code, `the sign-out question was expected, not ${asked.url.pathname} (${asked.status})`);
    arrived(await me.open(new URL(text(address), asked.url).href, { method: 'POST', body: new URLSearchParams({ session_code: code, confirmLogout: 'Sign out' }) }), '/');
    assert.match((await me.open('/account')).page, /Sign in to continue/, 'the website is closed after signing out');
  },
};

const percentile = (sorted, share) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
const report = { contract: 'accesslobby.signed-in-journey-load.v1', source: process.env.GITHUB_SHA ?? 'local', at: new Date().toISOString(), passed: false, groups: [] };
let stack;
try {
  stack = await startStack();
  const people = Array.from({ length: Math.max(...GROUPS) }, (_, n) => visitor(`load-${n}-${tag}@example.test`));
  for (let at = 0; at < people.length; at += 5) await Promise.all(people.slice(at, at + 5).map(({ email }) => stack.admin('/users', 'POST',
    { username: email, email, firstName: 'Load', enabled: true, emailVerified: true, credentials: [{ type: 'password', value: password, temporary: false }] })));
  for (const size of GROUPS) {
    const times = Object.fromEntries(Object.keys(journey).map(name => [name, []])), failures = {}, began = performance.now();
    await Promise.all(people.slice(0, size).map(async me => {
      for (const [name, work] of Object.entries(journey)) {
        const start = performance.now();
        try { await work(me); times[name].push(performance.now() - start); }
        catch (error) { const reason = `${name}: ${error.message.split('\n').slice(0, 5).join(' ').replace(/[0-9a-f-]{36}/g, '<id>')}`; failures[reason] = (failures[reason] ?? 0) + 1; return; }
      }
    }));
    const steps = Object.fromEntries(Object.entries(times).map(([name, list]) => { list.sort((a, b) => a - b);
      return [name, { done: list.length, p50: percentile(list, .5), p95: percentile(list, .95), max: Math.round(list.at(-1) ?? 0) }]; }));
    report.groups.push({ people: size, seconds: Math.round((performance.now() - began) / 100) / 10, steps, failures });
    console.info(`\n${size} at the same time, ${report.groups.at(-1).seconds} s`);
    for (const [name, value] of Object.entries(steps)) console.info(`  ${name}: ${value.done} done, median ${value.p50} ms, p95 ${value.p95} ms, slowest ${value.max} ms`);
    for (const [reason, count] of Object.entries(failures)) console.info(`  FAILED ${count}: ${reason}`);
  }
  assert(report.groups.every(group => !Object.keys(group.failures).length), 'Some journeys failed');
  const slow = report.groups.filter(group => group.people === BUDGET.people).flatMap(group => Object.entries(group.steps).filter(([, value]) => value.p95 > BUDGET.p95).map(([name]) => name));
  assert.deepEqual(slow, [], `Slower than ${BUDGET.p95} ms with ${BUDGET.people} at the same time`);
  report.passed = true;
} catch (error) {
  process.exitCode = 1;
  console.error(`not ok - ${error.message}`);
} finally {
  // The realm outlives this run; the people made for it do not.
  if (stack) {
    const made = await stack.admin(`/users?search=${tag}&max=200`).catch(() => []);
    for (const user of made) await stack.admin(`/users/${user.id}`, 'DELETE').catch(() => { process.exitCode = 1; });
  }
  await stack?.stop().catch(error => { console.error(error.message); process.exitCode = 1; });
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
