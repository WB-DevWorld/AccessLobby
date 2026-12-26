import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { trustFacts } from '../lib/trust-facts';

const source = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const number = (path: string, pattern: RegExp) => { const found = pattern.exec(source(path)); assert(found, `${path} no longer states ${pattern}`); return Number(found[1]); };

test('every number on the trust page is the one the service enforces', () => {
  const realm = 'infra/keycloak/reconcile-realm.sh';
  assert.equal(number(realm, /^password_policy='length\((\d+)\)/m), trustFacts.passwordMinimum);
  assert.equal(number(realm, /^events_expiration=(\d+)/m) / 86_400, trustFacts.signInRecordDays);
  assert.equal(number('apps/api/src/account-sessions.ts', /occurred_at>=clock_timestamp\(\)-interval '(\d+) days'/), trustFacts.securityHistoryDays);
  assert.equal(number('apps/api/src/account-deletion.ts', /deletionDueDays = (\d+)/), trustFacts.deletionDays);
  assert.equal(number('apps/api/src/mail-worker.ts', /addressRetentionDays = (\d+)/), trustFacts.invitationAddressDays);
  assert.equal(number('apps/api/src/second-person.ts', /approvalDays = (\d+)/), trustFacts.approvalDays);
});

test('the page calls the default legal texts drafts for as long as they are drafts', () => {
  for (const name of ['privacy-notice', 'terms-of-service']) assert.match(source(`docs/legal/${name}.md`), /DRAFT — NOT YET IN FORCE/);
  assert.match(source('apps/web/app/trust/page.tsx'), /legalPages\[document\]\.draft/);
});
