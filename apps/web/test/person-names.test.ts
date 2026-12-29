import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { personText, readPersonNames } from '../lib/person-names';

const ama = '22222222-2222-4222-8222-222222222222', kofi = '33333333-3333-4333-8333-333333333333';

test('names are read from an operator answer, and anything unreadable shows part of the ID instead', () => {
  assert.deepEqual([...readPersonNames({ personNames: [{ personId: ama.toUpperCase(), name: 'Ama Mensah' }, { personId: 'x', name: 'Nobody' },
    { personId: kofi, name: 'Kofi\u202eBoateng' }, { personId: kofi, name: 7 }, null] })], [[ama, 'Ama Mensah']]);
  for (const answer of [null, [], {}, { personNames: 'x' }]) assert.equal(readPersonNames(answer).size, 0);
  assert.equal(personText(ama, 'Ama Mensah'), 'Ama Mensah, ID 22222222'); assert.equal(personText(ama), 'person with ID 22222222');
});

/** NAM-002. An ID as text where a person belongs: `{row.personId}` or `<code>{item.requestedBy}</code>` between tags,
 * or in words that a screen reader or a confirmation reads. Use a component of components/person-name.tsx or member-name.tsx. */
const person = String.raw`(?:[\w.!?]*\.)?(?:\w*[pP]ersonId|requestedBy|changedBy|createdBy|closedBy|approvedBy|publishedBy|reviewedBy|grantedBy|revokedBy|actorId|person\.id)`;
const asText = new RegExp(String.raw`>[^<>{}=]*\{(?:[^{}<>]*[?:]\s*)?${person}!?\}`, 'g');
const inWords = new RegExp(String.raw`(?:aria-label|data-confirm|title|placeholder)=\{${'`'}[^${'`'}]*\$\{${person}\}`, 'g');
/** The places where the ID itself is the subject. */
const allowed: Record<string, number> = { 'admin/people/[id]/page.tsx': 1 };

test('no page shows a person as an ID', () => {
  assert.match('<td>{row.personId}</td>', asText); asText.lastIndex = 0;
  assert.match("<dd>{item.yours ? 'You' : item.requestedBy}</dd>", asText); asText.lastIndex = 0;
  assert.match('<button aria-label={`Revoke ${row.personId}`}>', inWords); inWords.lastIndex = 0;
  const web = fileURLToPath(new URL('..', import.meta.url)), found: Record<string, string[]> = {};
  for (const folder of ['app', 'components']) for (const file of readdirSync(join(web, folder), { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.tsx')) continue;
    const source = readFileSync(join(web, folder, file), 'utf8'), hits = [...source.matchAll(asText), ...source.matchAll(inWords)].map(hit => hit[0]);
    if (hits.length > (allowed[file] ?? 0)) found[file] = hits;
  }
  assert.deepEqual(found, {}, 'show a person with PersonLabel, PersonInline, OperatorPerson, MemberLabel or MemberName');
});
