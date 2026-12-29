import type { Pool, PoolClient } from 'pg';
import { OperatorError, OperatorStore, operatorContract } from './operators.js';
import type { AuthenticatedSubject } from './auth.js';
import { validId } from './organizations.js';
import { idsIn, nameSearch, readPersonNames } from './person-names.js';

export const auditPageLimit = 25;
export const auditExportLimit = 1000;
export const auditCsvHeader = '"id","occurredAt","action","actorPersonId","targetType","targetId","reference","actorName","targetName"';
export const auditCsvFilename = 'accesslobby-operator-history.csv';
export const auditCsvByteLimit = 1024 * 1024;

export type AuditQuery = { action?: string; actorPersonId?: string; actorName?: string; targetType?: string; targetId?: string; reference?: string;
  from?: string; to?: string; after?: string };
export type AuditEvent = { id: string; actorPersonId: string | null; action: string;
  targetType: string; targetId: string; reference: string; occurredAt: string };
const keys = ['action', 'actorPersonId', 'actorName', 'targetType', 'targetId', 'reference', 'from', 'to', 'after'] as const;
const actionPattern = /^(?:operator|application|person|machine_identity)\.[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,3}$/;
const fail = (code = 'invalid_audit_query'): never => { throw new OperatorError(400, code); };

function day(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Exact allowlist; repeated/structured query parameters cannot widen a read. */
export function parseAuditQuery(value: unknown): AuditQuery {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return fail();
  const query: AuditQuery = {};
  for (const [key, source] of Object.entries(value)) {
    if (!keys.includes(key as typeof keys[number]) || typeof source !== 'string' || source.length > 120 || /[\x00-\x1f\x7f]/.test(source)) return fail();
    const text = source.trim();
    if (!text) continue;
    if (key === 'action' && (text.length > 100 || !actionPattern.test(text))) return fail();
    if (key === 'targetType' && !/^[a-z][a-z0-9_]{0,79}$/.test(text)) return fail();
    if (key === 'actorName' && ([...text].length < 2 || [...text].length > 80)) return fail();
    if ((key === 'actorPersonId' || key === 'targetId') && !validId(text)) return fail();
    if ((key === 'from' || key === 'to') && !day(text)) return fail();
    if (key === 'after' && (!/^[1-9][0-9]{0,18}$/.test(text) || BigInt(text) > 9223372036854775807n)) return fail('invalid_admin_cursor');
    query[key as keyof AuditQuery] = key === 'actorPersonId' || key === 'targetId' ? text.toLowerCase() : text;
  }
  if (query.from && query.to && query.from > query.to) return fail();
  return query;
}

interface AuditRow { id: string; actor_person_id: string | null; action: string; target_type: string;
  target_id: string; reference: string; occurred_at: Date }
const present = (row: AuditRow): AuditEvent => ({ id: row.id, actorPersonId: row.actor_person_id,
  action: row.action, targetType: row.target_type, targetId: row.target_id, reference: row.reference,
  occurredAt: row.occurred_at.toISOString() });

/** Quote every cell. Prefix dangerous spreadsheet expressions even after hidden whitespace. */
export function auditCsvCell(value: string | null): string {
  const text = value ?? '';
  const safe = /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function auditEventsCsv(events: readonly AuditEvent[], names: ReadonlyMap<string, string> = new Map()): string {
  if (events.length > auditExportLimit) throw new Error('Audit export row limit exceeded');
  const rows = events.map(event => [event.id, event.occurredAt, event.action, event.actorPersonId,
    event.targetType, event.targetId, event.reference, names.get(event.actorPersonId ?? '') ?? null,
    names.get(event.targetId.toLowerCase()) ?? null].map(auditCsvCell).join(','));
  const csv = [auditCsvHeader, ...rows].join('\r\n') + '\r\n';
  if (Buffer.byteLength(csv, 'utf8') > auditCsvByteLimit) throw new Error('Audit export byte limit exceeded');
  return csv;
}

export class AuditToolsStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async list(actorId: string, source?: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actorId, 'read');
    const query = parseAuditQuery(source);
    return this.operators.read(actorId, async db => {
      const found = await this.rows(db, query, auditPageLimit + 1);
      const events = found.slice(0, auditPageLimit).map(present);
      return { contract: operatorContract, events,
        nextCursor: found.length > auditPageLimit ? events.at(-1)!.id : null };
    }, auth);
  }

  async export(actorId: string, source?: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actorId, 'read');
    const query = parseAuditQuery(source);
    return this.operators.read(actorId, async db => {
      const found = await this.rows(db, query, auditExportLimit + 1);
      const events = found.slice(0, auditExportLimit).map(present);
      // Serialize while current authority is locked. An export is a bounded read;
      // it writes no history event and cannot include a self-generated row.
      const names = new Map((await readPersonNames(db, idsIn(events))).map(item => [item.personId, item.name]));
      return { csv: auditEventsCsv(events, names), count: events.length, truncated: found.length > auditExportLimit };
    }, auth);
  }

  private async rows(db: PoolClient, query: AuditQuery, limit: number): Promise<AuditRow[]> {
    const literal = query.reference?.replace(/[\\%_]/g, '\\$&') ?? null;
    const result = await db.query<AuditRow>(`SELECT id,actor_person_id,action,target_type,target_id,reference,occurred_at
      FROM operator_audit_events
      WHERE ($1::text IS NULL OR action=$1)
        AND ($2::uuid IS NULL OR actor_person_id=$2::uuid)
        AND ($3::text IS NULL OR lower(target_id)=$3)
        AND ($4::text IS NULL OR reference ILIKE '%' || $4 || '%' ESCAPE '\\')
        AND ($5::date IS NULL OR occurred_at >= ($5::date::timestamp AT TIME ZONE 'UTC'))
        AND ($6::date IS NULL OR occurred_at < (($6::date + 1)::timestamp AT TIME ZONE 'UTC'))
        AND ($7::bigint IS NULL OR id < $7::bigint)
        AND ($8::text IS NULL OR target_type=$8)
        AND ($10::text IS NULL OR actor_person_id IN (SELECT person_id FROM person_names WHERE name ILIKE $10 ESCAPE '\\'))
      ORDER BY id DESC LIMIT $9`, [query.action ?? null, query.actorPersonId ?? null, query.targetId ?? null,
      literal, query.from ?? null, query.to ?? null, query.after ?? null, query.targetType ?? null, limit,
      query.actorName ? nameSearch(query.actorName) : null]);
    return result.rows;
  }
}
