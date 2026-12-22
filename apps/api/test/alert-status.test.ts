import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AlertStatus, alertSettings, failedSignIns, Alarm } from '../src/alert-status.js';

const issuer = 'https://identity.example/realms/first-party';
const line = (event: string, error: string, count: number, realm = 'first-party') =>
  `keycloak_user_events_total{error="${error}",event="${event}",realm="${realm}"} ${count}.0\n`;
const settings = { serverErrors: 2, signInFailures: 3, metricsUrl: 'http://iam:9000/metrics', realm: 'first-party' };

test('counts only the last half hour, and remembers a raised alarm for twelve hours', () => {
  let at = 0;
  const count = new Alarm(3, () => at);
  count.add(2);
  at = 29 * 60_000; count.add();
  assert.equal(count.total(), 3);
  assert.equal(count.state(), 'attention');
  at = 30 * 60_000;
  assert.equal(count.total(), 1);
  assert.equal(count.state(), 'recent');
  at = (12 * 60 + 29) * 60_000;
  assert.equal(count.state(), 'ok');
});

test('reads failed sign-ins for this realm only', () => {
  const metrics = '# TYPE keycloak_user_events_total counter\n' + line('login', '', 50) + line('login', 'user_not_found', 2) +
    line('login', 'invalid_user_credentials', 3) + line('code_to_token', 'invalid_code', 1) +
    line('logout', 'user_not_found', 9) + line('login', 'user_not_found', 9, 'master');
  assert.equal(failedSignIns(metrics, 'first-party'), 6);
  assert.equal(failedSignIns('', 'first-party'), 0);
});

test('raises on new failures, survives a Keycloak restart and says when it cannot see', async () => {
  let at = 0, body: string | null = line('login', 'user_not_found', 100);
  const alerts = new AlertStatus(settings, (async () => {
    if (body === null) throw new TypeError('fetch failed');
    return new Response(body);
  }) as typeof fetch, () => at);
  await alerts.sample();
  assert.equal(alerts.status().status, 'ok', 'old failures are only a baseline');
  body = line('login', 'user_not_found', 102); await alerts.sample();
  assert.equal(alerts.status().status, 'ok');
  body = line('login', 'user_not_found', 1); await alerts.sample();
  assert.deepEqual(alerts.status(), { status: 'attention', checks: { serverErrors: 'ok', signInFailures: 'attention' } });
  body = null; at = 40 * 60_000; await alerts.sample();
  assert.deepEqual(alerts.status(), { status: 'unknown', checks: { serverErrors: 'ok', signInFailures: 'unknown' } });
});

test('raises on server errors, with sign-in watching off when no address is set', () => {
  const alerts = new AlertStatus({ ...settings, metricsUrl: undefined });
  alerts.recordServerError();
  assert.deepEqual(alerts.status(), { status: 'ok', checks: { serverErrors: 'ok', signInFailures: 'off' } });
  alerts.recordServerError();
  assert.equal(alerts.status().status, 'attention');
});

test('thresholds have defaults and refuse nonsense', () => {
  assert.deepEqual(alertSettings({ ALERT_SERVER_ERRORS: '', IAM_METRICS_URL: '' }, issuer),
    { serverErrors: 5, signInFailures: 30, metricsUrl: undefined, realm: 'first-party' });
  assert.throws(() => alertSettings({ ALERT_SIGN_IN_FAILURES: '0' }, issuer), /ALERT_SIGN_IN_FAILURES/);
});

test('the page keeps the exact text the monitoring stack searches for (ALR-002)', () => {
  const alerts = new AlertStatus({ ...settings, serverErrors: 1, signInFailures: 1 });
  alerts.recordServerError();
  const page = JSON.stringify(alerts.status());
  assert.match(page, /"serverErrors"\s*:\s*"attention"/);
  assert.match(page, /"signInFailures"\s*:\s*"ok"/);
});
