import assert from 'node:assert/strict';
import test from 'node:test';
import { failureSummary, pageLocationCategory, pageLocationEvidence } from './diagnostics.mjs';

test('page locations are fixed categories and never carry the URL or its query', () => {
  const origin = 'https://iam.private-fixture.test:8443';
  assert.equal(pageLocationCategory('about:blank'), 'about_blank');
  assert.equal(pageLocationCategory(`${origin}/admin/master/console/#/master`), 'master_console');
  assert.equal(pageLocationCategory(`${origin}/realms/master/protocol/openid-connect/auth?code=secret&state=x`), 'master_authorization');
  assert.equal(pageLocationCategory(`${origin}/realms/master/login-actions/authenticate?session_code=secret`), 'master_login_actions');
  assert.equal(pageLocationCategory(`${origin}/realms/accesslobby-first-party/account`), 'other_realm_endpoint');
  assert.equal(pageLocationCategory('not a url'), 'unparsable');
});

test('page evidence is bounded when the page does not answer', async () => {
  const never = new Promise(() => {});
  const page = { url: () => 'https://iam.private-fixture.test:8443/admin/master/console/', evaluate: () => never,
    locator: () => ({ count: () => never }) };
  const started = Date.now();
  assert.deepEqual(await pageLocationEvidence(page, 50), { location: 'master_console', readyState: 'unavailable', usernameFields: -1 });
  assert.ok(Date.now() - started < 1000);
  const answering = { url: () => 'about:blank', evaluate: async () => '<script>', locator: () => ({ count: async () => 1 }) };
  assert.deepEqual(await pageLocationEvidence(answering, 50), { location: 'about_blank', readyState: 'unavailable', usernameFields: 1 });
});

test('the failure summary copies only fixed report fields', () => {
  const summary = failureSummary({
    failure: { phase: 'trusted_browser_login_form', category: 'assertion_or_prerequisite_failed',
      browser: { type: 'TimeoutError', operationTimedOut: true }, pageAtFailure: { location: 'master_console' }, raw: 'secret' },
    browserObservations: { navigationStatus: 200, mainFrameNavigations: 1, sameOriginRequests: 12, sameOriginInFlight: 3,
      failedRequests: 0, firstRequestFailure: null, sameOriginHttpErrors: 0, consoleAssetFailures: 0, runtimeErrors: 0,
      pageCrashed: false, masterAuthentication: false, extra: 'secret' },
    connectProxyAtOutcome: { acceptedTunnels: 6, upstreamConnected: 6, clientTimeouts: 0, upstreamTimeouts: 0,
      upstreamErrors: { other: 0 }, clientErrors: { other: 0 }, extra: 'secret' },
    servicesAtFailure: { iam: { running: true, oomKilled: false, logCategories: { ready: true }, startupFailure: 'x' } },
  });
  assert.equal(JSON.stringify(summary).includes('secret'), false);
  assert.equal(summary.phase, 'trusted_browser_login_form');
  assert.equal(summary.browser.sameOriginInFlight, 3);
  assert.deepEqual(summary.services.iam, { running: true, oomKilled: false, logCategories: { ready: true } });
  assert.deepEqual(failureSummary({ failure: { phase: 'prerequisites' } }).services, {});
});
