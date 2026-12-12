import assert from 'node:assert/strict';
import { test } from 'node:test';

test('sign-up is offered only when the deployment and the operator both allow it, and never on a failed check', async context => {
  const previous = { flag: process.env.PUBLIC_REGISTRATION_ENABLED, api: process.env.API_INTERNAL_URL };
  process.env.API_INTERNAL_URL = 'http://api.test';
  const calls: string[] = [];
  let answer: () => Response = () => new Response(null, { status: 204 });
  context.mock.method(globalThis, 'fetch', async (url: string) => { calls.push(url); return answer(); });
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { isRegistrationOpen } = await import('../lib/registration');
  try {
    process.env.PUBLIC_REGISTRATION_ENABLED = 'false';
    assert.equal(await isRegistrationOpen(), false);
    assert.deepEqual(calls, [], 'a closed deployment needs no check');
    process.env.PUBLIC_REGISTRATION_ENABLED = 'true';
    assert.deepEqual(await Promise.all([isRegistrationOpen(), isRegistrationOpen()]), [true, true]);
    assert.deepEqual(calls, ['http://api.test/v1/public/registration'], 'concurrent pages share one check');
    for (const refused of [() => new Response(null, { status: 403 }), () => new Response(null, { status: 503 }),
      () => new Response('', { status: 200 }), () => { throw new Error('unreachable'); }]) {
      answer = refused; context.mock.timers.tick(2_001);
      assert.equal(await isRegistrationOpen(), false);
    }
    answer = () => new Response(null, { status: 204 }); context.mock.timers.tick(2_001);
    assert.equal(await isRegistrationOpen(), true, 'reopening is picked up within seconds');
  } finally {
    for (const [key, value] of [['PUBLIC_REGISTRATION_ENABLED', previous.flag], ['API_INTERNAL_URL', previous.api]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
