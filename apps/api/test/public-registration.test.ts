import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from '../src/config.js';
import { registrationOpen } from '../src/platform-registration.js';

const environment = { DATABASE_URL: 'postgresql://local.invalid/fixture', OIDC_ISSUER: 'https://registration.fixture.invalid',
  OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web' };

test('PUBLIC_REGISTRATION_ENABLED defaults closed and accepts only explicit lowercase booleans', () => {
  assert.equal(config(environment).publicRegistrationEnabled, false, 'unset is closed, as in every compose file');
  assert.equal(config({ ...environment, PUBLIC_REGISTRATION_ENABLED: 'false' }).publicRegistrationEnabled, false);
  assert.equal(config({ ...environment, PUBLIC_REGISTRATION_ENABLED: 'true' }).publicRegistrationEnabled, true);
  for (const value of ['', 'TRUE', 'True', '1', 'yes', ' true ']) {
    assert.throws(() => config({ ...environment, PUBLIC_REGISTRATION_ENABLED: value }),
      /PUBLIC_REGISTRATION_ENABLED must be true or false/);
  }
});

test('a closed deployment refuses before the AccessLobby or app switch is read', async () => {
  let reads = 0;
  const platform = (open: boolean) => ({ admits: async () => { reads += 1; return open; } });
  const app = (open: boolean) => async () => { reads += 1; return open; };
  assert.equal(await registrationOpen(false, platform(true), app(true)), false, 'realm-wide closed wins over open switches');
  assert.equal(await registrationOpen(false, platform(true)), false);
  assert.equal(reads, 0, 'no database read while the deployment is closed');
  assert.equal(await registrationOpen(true, platform(true)), true);
  assert.equal(await registrationOpen(true, platform(true), app(true)), true);
  assert.equal(await registrationOpen(true, platform(false), app(true)), false);
  assert.equal(await registrationOpen(true, platform(true), app(false)), false);
  await assert.rejects(registrationOpen(true, { admits: () => Promise.reject(new Error('down')) }), /down/,
    'a failed read never admits');
});
