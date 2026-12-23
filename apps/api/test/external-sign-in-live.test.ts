/** The outside sign-in journey against a real AccessLobby realm on a loopback
 * Keycloak. Skipped unless EXTERNAL_LIVE_ISSUER names it; see
 * infra/scripts/render-external-live-realm.py for the disposable realm. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditExternalPrivacy, type ExternalExposure } from '../src/external-privacy.js';
import { externalFixture, type SignInPage } from './external-sign-in-fixture.js';

const issuer = process.env.EXTERNAL_LIVE_ISSUER, password = process.env.EXTERNAL_LIVE_PASSWORD;
if (issuer && new URL(issuer).hostname !== '127.0.0.1') throw new Error('Disposable loopback fixture required');
const page = (username: string): SignInPage => html => {
  const tag = (html.match(/<form\b[^>]*>/gi) ?? []).find(form => /id="kc-form-login"/.test(form));
  const action = tag?.match(/action="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
  if (!action) throw new Error('expected_login_form');
  return { action, form: new URLSearchParams({ username, password: password!, credentialId: '' }) };
};

test('real Keycloak: one sign-in, two companies, nothing that matches a person', { skip: !issuer || !password || !process.env.TEST_DATABASE_URL }, () =>
  externalFixture(async f => {
    const records = await f.recorded(), apps = [await records.company('Test shop'), await records.company('Test clinic')];
    const browser = f.browser(), exposures: ExternalExposure[] = [];
    for (const app of apps) {
      const asked = await browser.signIn(app, { scope: 'openid profile email' });
      assert.equal(asked.landed.pathname, `/apps/sharing/${app.id}/sign_in`);
      await (await records.person()).answer(app.id, 'allowed', false, true);
      const landed = new URL((await browser.follow(`${f.service.origin}/interaction/${asked.query.get('continue')}/permission`)).url);
      const seen = await f.complete(app, { query: landed.searchParams, verifier: asked.verifier });
      assert.equal(seen.userInfo.email, 'ama@example.test');
      assert(!('name' in seen.userInfo));
      exposures.push({ clientId: app.clientId, subject: seen.idToken.sub as string, idToken: seen.idToken, accessToken: null,
        userInfo: seen.userInfo, allowedClaims: ['email', 'email_verified'] });
    }
    // The password was typed once; the second app used the same AccessLobby sign-in.
    assert.equal(f.prompts(), 1);
    const link = (await f.db.pool.query<{ person_id: string; subject: string }>('SELECT person_id,subject FROM iam_subject_links WHERE issuer=$1', [issuer])).rows;
    assert.equal(link.length, 1);
    assert.notEqual(exposures[0]!.idToken.sid, exposures[1]!.idToken.sid);
    assert.deepEqual(auditExternalPrivacy(exposures, [link[0]!.person_id, link[0]!.subject]).findings, []);
  }, { issuer: issuer!, page: page('ama') }));
