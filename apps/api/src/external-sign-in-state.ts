import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { errors, type Adapter, type AdapterPayload } from 'oidc-provider';

export const stateHash = (value: string) => createHash('sha256').update(value).digest('hex');
interface StateRow { payload: AdapterPayload; consumed: string | null }
const columns = 'payload,extract(epoch FROM consumed_at)::bigint AS consumed';
/** Expired rows removed per write, so cleanup never makes one sign-in slow. */
const cleanupBatch = 100;

/** EXT-001: storage for the outside sign-in service, in PostgreSQL. Identifiers
 * of codes, tokens and sessions are kept only as hashes. */
export class ExternalSignInState implements Adapter {
  constructor(private readonly pool: Pool, private readonly model: string) {}

  async upsert(id: string, payload: AdapterPayload, expiresIn: number): Promise<void> {
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw new Error('external_state_must_expire');
    // The identifier is a bearer secret; it is put back when the row is found.
    const { jti: _secret, session, ...rest } = payload;
    // An unfinished sign-in also carries the browser session's identifier. Nothing reads it back.
    const { cookie: _cookie, ...browser } = session ?? {};
    const stored = { ...rest, ...(session ? { session: browser } : {}) };
    await this.pool.query(`INSERT INTO external_sign_in_state(model,id_hash,payload,grant_hash,uid_hash,expires_at)
      VALUES($1,$2,$3,$4,$5,clock_timestamp()+make_interval(secs=>$6))
      ON CONFLICT (model,id_hash) DO UPDATE SET payload=EXCLUDED.payload,grant_hash=EXCLUDED.grant_hash,
        uid_hash=EXCLUDED.uid_hash,expires_at=EXCLUDED.expires_at`,
    [this.model, stateHash(id), JSON.stringify(stored), payload.grantId ? stateHash(payload.grantId) : null, payload.uid ? stateHash(payload.uid) : null, expiresIn]);
    await this.pool.query(`DELETE FROM external_sign_in_state WHERE (model,id_hash) IN (SELECT model,id_hash FROM external_sign_in_state
      WHERE expires_at<=clock_timestamp() ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)`, [cleanupBatch]);
  }

  private present(row: StateRow | undefined, id?: string): AdapterPayload | undefined {
    if (!row) return undefined;
    return { ...row.payload, ...(id === undefined ? {} : { jti: id }), ...(row.consumed === null ? {} : { consumed: Number(row.consumed) }) };
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    return this.present((await this.pool.query<StateRow>(`SELECT ${columns} FROM external_sign_in_state
      WHERE model=$1 AND id_hash=$2 AND expires_at>clock_timestamp()`, [this.model, stateHash(id)])).rows[0], id);
  }

  async findByUid(uid: string): Promise<AdapterPayload | undefined> {
    return this.present((await this.pool.query<StateRow>(`SELECT ${columns} FROM external_sign_in_state
      WHERE model=$1 AND uid_hash=$2 AND expires_at>clock_timestamp()`, [this.model, stateHash(uid)])).rows[0]);
  }

  /** Device sign-in is not offered. */
  async findByUserCode(): Promise<undefined> { return undefined; }

  async consume(id: string): Promise<void> {
    // Two exchanges of one code at the same time: only the first may continue.
    const changed = await this.pool.query(`UPDATE external_sign_in_state SET consumed_at=clock_timestamp()
      WHERE model=$1 AND id_hash=$2 AND consumed_at IS NULL`, [this.model, stateHash(id)]);
    if (!changed.rowCount) throw new errors.InvalidGrant('already used');
  }

  /** Reads and removes a row in one step, so it works exactly once. */
  async take(id: string): Promise<AdapterPayload | undefined> {
    return this.present((await this.pool.query<StateRow>(`DELETE FROM external_sign_in_state
      WHERE model=$1 AND id_hash=$2 AND expires_at>clock_timestamp() RETURNING ${columns}`, [this.model, stateHash(id)])).rows[0], id);
  }

  async destroy(id: string): Promise<void> {
    await this.pool.query('DELETE FROM external_sign_in_state WHERE model=$1 AND id_hash=$2', [this.model, stateHash(id)]);
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await this.pool.query('DELETE FROM external_sign_in_state WHERE grant_hash=$1', [stateHash(grantId)]);
  }
}
