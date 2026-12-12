import assert from 'node:assert/strict';
import test from 'node:test';
import { AppEntryError, loadAppEntry } from '../app-entry.mjs';
import { appEntryRequired } from '../config.mjs';

const person = { accessToken: 'server-only' };
const appId = 'a578d4dc-4444-4444-8888-0231d5902d14';
const reply = body => async (url, init) => {
  assert.equal(url, 'https://api.test/v1/application-entry');
  assert.equal(init.headers.authorization, 'Bearer server-only');
  return { ok: true, json: async () => body };
};
test('entry check accepts only the current token client and positive contract', async () => {
  const valid = { contract: 'accesslobby.app-entry.v0.1', applicationId: appId, clientId: 'my-app', admitted: true };
  assert.equal(await loadAppEntry('https://api.test', person, 'my-app', reply(valid)), appId);
  for (const body of [{ ...valid, clientId: 'another-app' }, { ...valid, admitted: false }, { ...valid, applicationId: 'no' }]) {
    await assert.rejects(loadAppEntry('https://api.test', person, 'my-app', reply(body)),
      error => error instanceof AppEntryError && error.status === 503);
  }
  assert.equal(appEntryRequired('true'), true);
  assert.equal(appEntryRequired('false'), false);
});

test('entry refusals keep the API status and known code; outages carry neither', async () => {
  const refuse = (status, error) => async () => new Response(JSON.stringify({ error }), { status });
  for (const [status, error, expected] of [[403, 'application_entry_denied', 403], [403, 'application_unavailable', 403],
    [401, 'session_ended', 503], [429, 'request_budget_exceeded', 503], [503, 'identity_unavailable', 503]]) {
    await assert.rejects(loadAppEntry('https://api.test', person, 'my-app', refuse(status, error)),
      failure => failure instanceof AppEntryError && failure.status === expected && failure.httpStatus === status && failure.code === error);
  }
  await assert.rejects(loadAppEntry('https://api.test', person, 'my-app', async () => { throw new TypeError('fetch failed'); }),
    failure => failure instanceof AppEntryError && failure.status === 503 && failure.httpStatus === undefined);
  let headers;
  await loadAppEntry('https://api.test', person, 'my-app', async (url, init) => { headers = init.headers;
    return { ok: true, json: async () => ({ contract: 'accesslobby.app-entry.v0.1', applicationId: appId, clientId: 'my-app', admitted: true }) }; },
  { requestId: 'req_1' });
  assert.equal(headers['x-request-id'], 'req_1');
});
