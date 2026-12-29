import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { parseInviterName } from './inviter-name.js';
import { validId } from './organizations.js';

/**
 * NAM-002: the name on a person's own account, for showing and nothing else.
 *
 * Who may read one: platform operators, for the people in their own answers,
 * and the managers of an app, for people who use that app (it already receives
 * the name) or gave their name when they asked to be let in. Organizations keep
 * their own rule (NAM-001): members see the name a person chose to show there.
 */
export type PersonNameEntry = { personId: string; name: string };
type Database = Pool | PoolClient;
const maximumNames = 2000;

/** From the claims of a verified token. Undefined: the token does not speak about the name.
 * Null: it does, and there is none that can be shown (a link or a phone number is not a name). */
export function accountName(claims: Record<string, unknown>): string | null | undefined {
  // `preferred_username` comes with the profile scope, like the name itself.
  if (claims.name === undefined && claims.preferred_username === undefined) return undefined;
  try { return parseInviterName(claims.name); } catch { return null; }
}

export class PersonNamesStore {
  constructor(private readonly pool: Pool) {}

  /** At a person's own verified visit. The caller must not let a failure here stop the sign-in. */
  async record(personId: string, actor: AuthenticatedSubject): Promise<void> {
    const name = actor.accountName;
    if (name === undefined) return;
    if (name === null) { await this.pool.query('DELETE FROM person_names WHERE person_id=$1', [personId]); return; }
    // Nearly every visit brings the same name: one read, no write.
    if ((await this.pool.query('SELECT 1 FROM person_names WHERE person_id=$1 AND name=$2', [personId, name])).rowCount) return;
    // Never for a suspended person: a visit that is still under way must not bring back the name of a closed account.
    await this.pool.query(`INSERT INTO person_names(person_id,name) SELECT id,$2 FROM persons WHERE id=$1 AND status='active' FOR SHARE
      ON CONFLICT(person_id) DO UPDATE SET name=EXCLUDED.name,updated_at=clock_timestamp()`, [personId, name]);
  }
}

/** Every ID in an answer, wherever it stands. IDs of other things find no name. */
export function idsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'string') { if (validId(value)) found.add(value.toLowerCase()); }
  else if (Array.isArray(value)) for (const item of value) idsIn(item, found);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) idsIn(item, found);
  return found;
}

export async function readPersonNames(db: Database, ids: Iterable<string>): Promise<PersonNameEntry[]> {
  const wanted = [...new Set(ids)].slice(0, maximumNames);
  if (!wanted.length) return [];
  return (await db.query<{ person_id: string; name: string }>('SELECT person_id,name FROM person_names WHERE person_id=ANY($1::uuid[]) ORDER BY person_id',
    [wanted])).rows.map(row => ({ personId: row.person_id, name: row.name }));
}

/** Adds `personNames` to an operator's answer, so that no console page has to ask again or can forget to. */
export async function withPersonNames(db: Database, answer: unknown): Promise<unknown> {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer) || !('contract' in answer)) return answer;
  return { ...answer, personNames: await readPersonNames(db, idsIn(answer)) };
}

/** Text for ILIKE … ESCAPE '\', with the person's own % and _ taken literally. */
export const nameSearch = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** ORDER BY for lists of people: by name, then those without one, each in ID order. */
export const nameOrder = (name: string, id: string) => `${name} IS NULL,lower(${name}),${id}`;
/** The rows after the person whose ID is the cursor, in that order. `names` is the table or CTE that holds each shown name. */
export const afterPerson = (cursor: string, name: string, id: string, names = 'person_names') => `(${cursor}::uuid IS NULL
  OR (${name} IS NULL,COALESCE(lower(${name}),''),${id})>(SELECT shown.name IS NULL,COALESCE(lower(shown.name),''),${cursor}::uuid
    FROM (SELECT 1) one LEFT JOIN ${names} shown ON shown.person_id=${cursor}::uuid))`;
