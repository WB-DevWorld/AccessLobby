import { randomUUID } from 'node:crypto';
import { calculateJwkThumbprint, exportJWK, importJWK, importSPKI, type JWK } from 'jose';
import type { Pool, PoolClient } from 'pg';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { validId } from './organizations.js';
import { protectedSuspensionClients } from './suspend-app.js';

export const applicationKeysContract = 'accesslobby.application-keys.v0.1' as const;
/** One in use, and one more while it is being replaced. */
export const maximumApplicationKeys = 2;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const encoded = (value: unknown, minimum: number, maximum: number): value is string =>
  typeof value === 'string' && value.length >= minimum && value.length <= maximum && /^[A-Za-z0-9_-]+$/.test(value);

export type ApplicationPublicKey = { kty: 'EC'; crv: 'P-256'; x: string; y: string } | { kty: 'RSA'; n: string; e: 'AQAB' };
export const applicationKeyAlgorithm = (key: ApplicationPublicKey) => key.kty === 'EC' ? 'ES256' as const : 'RS256' as const;

/**
 * Accepts one public key, as PEM ("BEGIN PUBLIC KEY") or JWK text: P-256, or RSA
 * of 2048 to 4096 bits. Anything with a private part is refused with its own
 * code, because its owner has just sent a secret and must make a new pair.
 */
export async function parseApplicationKey(input: unknown): Promise<{ key: ApplicationPublicKey; keyId: string }> {
  const invalid = () => fail(400, 'invalid_application_key');
  if (typeof input !== 'string' || input.length > 4096) return invalid();
  const text = input.trim();
  if (/PRIVATE KEY/.test(text)) return fail(400, 'application_key_is_private');
  let jwk: Record<string, unknown> | undefined;
  if (text.startsWith('-----BEGIN PUBLIC KEY-----')) {
    for (const algorithm of ['ES256', 'RS256']) {
      try { jwk = await exportJWK(await importSPKI(text, algorithm, { extractable: true })) as Record<string, unknown>; break; } catch { /* Try the other kind. */ }
    }
  } else {
    try { jwk = JSON.parse(text) as Record<string, unknown>; } catch { return invalid(); }
  }
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return invalid();
  if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some(member => member in jwk)) return fail(400, 'application_key_is_private');
  let key: ApplicationPublicKey;
  if (jwk.kty === 'EC' && jwk.crv === 'P-256' && encoded(jwk.x, 43, 43) && encoded(jwk.y, 43, 43)) {
    key = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  } else if (jwk.kty === 'RSA' && jwk.e === 'AQAB' && encoded(jwk.n, 342, 683)) {
    const modulus = Buffer.from(jwk.n, 'base64url');
    if (modulus.length < 256 || modulus.length > 512 || modulus[0]! < 0x80) return invalid();
    key = { kty: 'RSA', n: jwk.n, e: 'AQAB' };
  } else return invalid();
  // Importing proves an EC point is on the curve.
  try { await importJWK(key as JWK, applicationKeyAlgorithm(key)); } catch { return invalid(); }
  return { key, keyId: await calculateJwkThumbprint(key as JWK) };
}

/** SQL for "the person who added key k may still manage app a". They may hold the private half. */
const adderManages = `(EXISTS (SELECT 1 FROM persons adder WHERE adder.id=k.added_by AND adder.status='active') AND ${managedApplicationPredicate('a', 'k.added_by')})`;

/** How many current keys were added by someone who no longer manages the app. */
export async function keysToReplace(db: PoolClient, appId: string): Promise<number> {
  return (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM application_keys k JOIN applications a ON a.id=k.application_id
    WHERE k.application_id=$1 AND k.removed_at IS NULL AND NOT ${adderManages}`, [appId])).rows[0]!.count;
}

interface AppRow { id: string; client_id: string; name: string; status: string; trust_class: string; owner_person_id: string; owner_organization_id: string | null }
interface SettingRow { required: boolean; revision: number; applied_revision: number; last_error: string | null }

/** DEV-003. The app's managers add, replace and remove its keys; the private worker does the rest. */
export class ApplicationKeyStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(manager: string, appId: string, actor: AuthenticatedSubject, write: boolean,
    work: (db: PoolClient, app: AppRow) => Promise<T>): Promise<T> {
    if (!validId(manager) || !validId(appId)) return fail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<AppRow>(`SELECT id,client_id,name,status,trust_class,owner_person_id,owner_organization_id FROM applications
        WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR ${write ? 'UPDATE' : 'SHARE'}`, [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) return fail(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, actor);
      const result = await work(db, app);
      await authenticateApplicationOwnerRead(db, manager, actor);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async view(db: PoolClient, app: AppRow) {
    const setting = (await db.query<SettingRow>('SELECT required,revision,applied_revision,last_error FROM application_key_settings WHERE application_id=$1', [app.id])).rows[0];
    const keys = (await db.query<{ id: string; key_id: string; kty: 'EC' | 'RSA'; added_at: Date; adder_manages: boolean }>(
      `SELECT k.id,k.key_id,k.public_key->>'kty' AS kty,k.added_at,${adderManages} AS adder_manages FROM application_keys k JOIN applications a ON a.id=k.application_id
        WHERE k.application_id=$1 AND k.removed_at IS NULL ORDER BY k.added_at,k.id`, [app.id])).rows;
    const revision = setting?.revision ?? 0;
    return { application: { id: app.id, clientId: app.client_id, name: app.name }, revision, required: setting?.required ?? false,
      // in_place: the sign-in service is confirmed to have exactly these keys and this rule.
      state: revision === (setting?.applied_revision ?? 0) ? 'in_place' as const : 'waiting' as const, problem: setting?.last_error ?? null,
      canChange: app.status === 'active' && app.trust_class === 'first_party' && !protectedSuspensionClients.has(app.client_id),
      maximumKeys: maximumApplicationKeys,
      keys: keys.map(key => ({ id: key.id, keyId: key.key_id, algorithm: key.kty === 'EC' ? 'ES256' as const : 'RS256' as const,
        addedAt: key.added_at.toISOString(), addedByCurrentManager: key.adder_manages })) };
  }

  async detail(manager: string, appId: string, actor: AuthenticatedSubject) {
    return this.transaction(manager, appId, actor, false, async (db, app) => ({ contract: applicationKeysContract, ...await this.view(db, app) }));
  }

  /** Every change names the revision it was made against, so two managers cannot undo each other unseen. */
  private change(manager: string, appId: string, actor: AuthenticatedSubject, expectedRevision: unknown,
    action: 'key_added' | 'key_removed' | 'keys_required' | 'keys_optional',
    work: (db: PoolClient, app: AppRow, view: Awaited<ReturnType<ApplicationKeyStore['view']>>) => Promise<boolean>) {
    if (!Number.isSafeInteger(expectedRevision)) return fail(400, 'invalid_application_key_change');
    return this.transaction(manager, appId, actor, true, async (db, app) => {
      const view = await this.view(db, app);
      if (!view.canChange) return fail(409, 'application_keys_unavailable');
      if (view.revision !== expectedRevision) return fail(409, 'application_keys_changed');
      if (await work(db, app, view)) {
        await db.query(`INSERT INTO application_key_settings(application_id) VALUES($1) ON CONFLICT (application_id) DO UPDATE SET
          revision=application_key_settings.revision+1,attempts=0,next_attempt_at=clock_timestamp(),last_error=NULL`, [app.id]);
        await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [app.id, manager, `application.${action}`]);
      }
      return { contract: applicationKeysContract, ...await this.view(db, app) };
    });
  }

  async add(manager: string, appId: string, actor: AuthenticatedSubject, input: unknown) {
    const body = exactBody(input, ['expectedRevision', 'publicKey']);
    const { key, keyId } = await parseApplicationKey(body.publicKey);
    return this.change(manager, appId, actor, body.expectedRevision, 'key_added', async (db, app, view) => {
      if (view.keys.length >= maximumApplicationKeys) return fail(409, 'application_key_limit');
      const added = await db.query('INSERT INTO application_keys(id,application_id,public_key,key_id,added_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT (key_id) DO NOTHING',
        [randomUUID(), app.id, JSON.stringify(key), keyId, manager]);
      return added.rowCount ? true : fail(409, 'application_key_used');
    });
  }

  async remove(manager: string, appId: string, actor: AuthenticatedSubject, id: unknown, input: unknown) {
    const body = exactBody(input, ['expectedRevision']);
    if (!validId(id)) return fail(404, 'application_key_not_found');
    return this.change(manager, appId, actor, body.expectedRevision, 'key_removed', async (db, app, view) => {
      if (!view.keys.some(key => key.id === id)) return fail(404, 'application_key_not_found');
      // Removing the only working key of an app that must use one would stop every sign-in.
      if (view.required && view.keys.length === 1) return fail(409, 'application_key_last');
      if (view.required && view.state !== 'in_place') return fail(409, 'application_key_not_ready');
      await db.query('UPDATE application_keys SET removed_by=$3,removed_at=clock_timestamp() WHERE id=$1 AND application_id=$2', [id, app.id, manager]);
      return true;
    });
  }

  async require(manager: string, appId: string, actor: AuthenticatedSubject, input: unknown) {
    const body = exactBody(input, ['expectedRevision', 'required']), required = body.required;
    if (typeof required !== 'boolean') return fail(400, 'invalid_application_key_change');
    return this.change(manager, appId, actor, body.expectedRevision, required ? 'keys_required' : 'keys_optional', async (db, app, view) => {
      if (view.required === required) return false;
      if (required && (!view.keys.length || view.state !== 'in_place')) return fail(409, 'application_key_not_ready');
      // An activation being repeated expects the client as it was approved.
      if (required && (await db.query("SELECT 1 FROM application_activation_jobs WHERE application_id=$1 AND status IN ('queued','running')", [app.id])).rowCount) {
        return fail(409, 'application_key_not_ready');
      }
      await db.query('UPDATE application_key_settings SET required=$2 WHERE application_id=$1', [app.id, required]);
      return true;
    });
  }
}

function exactBody(input: unknown, fields: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join() !== fields.join()) return fail(400, 'invalid_application_key_change');
  return input as Record<string, unknown>;
}
