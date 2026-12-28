/**
 * ADR 037: the private mail worker.
 *
 * Its own service with no HTTP port, like the activation worker. It alone
 * holds AccessLobby's mail account. It sends the organization invitations that
 * the API queued (INV-001), the warnings when two accounts are joined
 * (MRG-001), and removes invited addresses that are no longer
 * needed. Without a mail account it still runs, reports `not_set_up` and does
 * that clean-up. Once an hour it also removes sharing records that ended 3
 * years ago (CNS-007).
 */
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { databaseUrl } from './database-url.js';
import { invitationMail } from './invitation-mail.js';
import { removeOldStaffRecords } from './staff-import.js';
import { hourlyHistoryRemoval } from './history-retention.js';
import { hourlySharingRemoval } from './sharing-retention.js';
import { sendMergeMail } from './account-merge-mail.js';
import { mailConfig, smtpSender, type SendMail } from './mail-sender.js';

/** In the unprivileged user's own home, not a shared temporary directory. The health check reads it. */
export const aliveFile = join(homedir(), '.accesslobby-mail-worker.alive');
export const addressRetentionDays = 30;
/** Emails to one address in a day, across every organization. */
export const perAddressPerDay = 5;
const passSeconds = 10, maxAttempts = 5;
const retryMinutes = [1, 5, 30, 120] as const;

export type MailWorkerState = 'not_set_up' | 'ready' | 'limited' | 'mail_unavailable';
export interface MailWorkerConfig { pool: Pool; webOrigin: string; send: SendMail | null; hourlyLimit: number }
export type MailTick = { state: MailWorkerState; invitationId?: string; mergeMailId?: string; outcome?: 'sent' | 'failed' | 'retry' };

export function parseHourlyMailLimit(value: string | undefined): number {
  if (value === undefined || value === '') return 60;
  if (!/^[1-9][0-9]{0,3}$/.test(value)) throw new Error('MAIL_MAX_PER_HOUR must be 1 to 9999');
  return Number(value);
}

export function parseWebOrigin(value: string | undefined): string {
  const url = new URL(value ?? '');
  if (url.origin !== value || (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('WEB_BASE_URL must be the HTTPS origin of the website');
  }
  return url.origin;
}

/** The address, and the name the inviter gave, are kept only while someone may need to recognize the invitation. */
export async function removeOldAddresses(pool: Pool): Promise<number> {
  await pool.query(`UPDATE organization_invitations SET inviter_name=NULL
    WHERE inviter_name IS NOT NULL AND LEAST(expires_at,COALESCE(decided_at,expires_at))<clock_timestamp()-make_interval(days=>$1)`,
  [addressRetentionDays]);
  return (await pool.query(`UPDATE organization_email_invitations SET email=NULL,inviter_name=NULL
    WHERE (email IS NOT NULL OR inviter_name IS NOT NULL) AND LEAST(expires_at,COALESCE(decided_at,expires_at))<clock_timestamp()-make_interval(days=>$1)`,
  [addressRetentionDays])).rowCount ?? 0;
}

interface QueuedRow { id: string; email: string; organization_name: string; role: 'administrator' | 'member'; expires_at: Date; delivery_attempts: number }

/** One pass: at most one email. The attempt is recorded before sending, so a
 * crash can delay an email or, rarely, repeat it, but never loop on it. */
export async function mailTick(config: MailWorkerConfig): Promise<MailTick> {
  const { pool, send } = config;
  const done = async (result: MailTick) => {
    await pool.query('UPDATE mail_worker_status SET seen_at=clock_timestamp(),state=$1 WHERE singleton', [result.state]);
    return result;
  };
  await removeOldAddresses(pool);
  await removeOldStaffRecords(pool);
  if (!send) return done({ state: 'not_set_up' });
  const sent = (await pool.query<{ count: number }>(`SELECT ((SELECT count(*) FROM organization_email_invitations WHERE delivered_at>clock_timestamp()-interval '1 hour')
    +(SELECT count(*) FROM account_merge_mails WHERE sent_at>clock_timestamp()-interval '1 hour'))::int AS count`)).rows[0]!.count;
  if (sent >= config.hourlyLimit) return done({ state: 'limited' });
  // MRG-001: a warning about somebody's account goes before any invitation.
  const merge = await sendMergeMail(pool, send, config.webOrigin, retryMinutes);
  if (merge?.outcome === 'unavailable') return done({ state: 'mail_unavailable' });
  if (merge) return done({ state: 'ready', mergeMailId: merge.mailId, outcome: merge.outcome });
  // Same rule as answering: a live invitation of an active organization, from an inviter who may still issue it.
  const row = (await pool.query<QueuedRow>(`UPDATE organization_email_invitations q
      SET delivery_attempts=q.delivery_attempts+1,delivery_after=clock_timestamp()+interval '5 minutes'
    FROM (SELECT i.id,o.name AS organization_name FROM organization_email_invitations i JOIN organizations o ON o.id=i.organization_id
        WHERE i.delivery='queued' AND i.status='pending' AND i.email IS NOT NULL AND i.expires_at>clock_timestamp()
          AND i.delivery_after<=clock_timestamp() AND i.delivery_attempts<$1 AND o.status='active'
          AND EXISTS(SELECT 1 FROM persons p JOIN organization_memberships m ON m.person_id=p.id
            WHERE p.id=i.invited_by AND p.status='active' AND m.organization_id=i.organization_id AND m.status='active'
              AND (m.role='owner' OR (m.role='administrator' AND i.role='member')))
          AND (SELECT count(*) FROM organization_email_invitations s WHERE s.email=i.email
            AND s.delivered_at>clock_timestamp()-interval '1 day')<$2
        -- A large staff import waits behind invitations people sent by hand.
        ORDER BY EXISTS(SELECT 1 FROM staff_import_people f WHERE f.invitation_id=i.id),i.delivery_after,i.id LIMIT 1 FOR UPDATE OF i SKIP LOCKED) next
    WHERE q.id=next.id RETURNING q.id,q.email,next.organization_name,q.role,q.expires_at,q.delivery_attempts`,
  [maxAttempts, perAddressPerDay])).rows[0];
  if (!row) {
    // A worker that stopped during its last attempt leaves a row nobody would pick up again.
    await pool.query(`UPDATE organization_email_invitations SET delivery='failed'
      WHERE delivery='queued' AND delivery_attempts>=$1 AND delivery_after<=clock_timestamp()`, [maxAttempts]);
    return done({ state: 'ready' });
  }
  const outcome = await send(invitationMail({ id: row.id, email: row.email, organizationName: row.organization_name, role: row.role,
    expiresAt: row.expires_at }, config.webOrigin, row.delivery_attempts));
  if (outcome === 'sent') {
    await pool.query("UPDATE organization_email_invitations SET delivery='sent',delivered_at=clock_timestamp() WHERE id=$1", [row.id]);
    return done({ state: 'ready', invitationId: row.id, outcome: 'sent' });
  }
  if (outcome === 'unavailable') {
    // The account's problem, not this invitation's: give the attempt back and wait.
    await pool.query(`UPDATE organization_email_invitations SET delivery_attempts=delivery_attempts-1,
      delivery_after=clock_timestamp()+interval '1 minute' WHERE id=$1`, [row.id]);
    return done({ state: 'mail_unavailable' });
  }
  const final = outcome === 'refused' || row.delivery_attempts >= maxAttempts;
  await pool.query(`UPDATE organization_email_invitations SET delivery=$2,delivery_after=clock_timestamp()+make_interval(mins=>$3) WHERE id=$1`,
    [row.id, final ? 'failed' : 'queued', final ? 0 : retryMinutes[row.delivery_attempts - 1]!]);
  return done({ state: 'ready', invitationId: row.id, outcome: final ? 'failed' : 'retry' });
}

async function main() {
  const connection = databaseUrl();
  if (!connection) throw new Error('DATABASE_URL (or DATABASE_URL_FILE) is required');
  const mail = mailConfig();
  const config: MailWorkerConfig = { pool: new Pool({ connectionString: connection, max: 2 }), webOrigin: parseWebOrigin(process.env.WEB_BASE_URL),
    send: mail && smtpSender(mail), hourlyLimit: parseHourlyMailLimit(process.env.MAIL_MAX_PER_HOUR) };
  config.pool.on('error', () => { /* A dropped idle connection is retried on the next pass. */ });
  let stopping = false, wake: (() => void) | undefined;
  const stop = () => { stopping = true; wake?.(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  console.info(JSON.stringify({ worker: 'accesslobby-mail-worker', started: true, account: mail ? 'set' : 'not_set_up', hourlyLimit: config.hourlyLimit }));
  let last = '';
  const removeEnded = hourlySharingRemoval(), removeOldHistory = hourlyHistoryRemoval();
  while (!stopping) {
    let delay = passSeconds * 1000;
    try {
      const result = await mailTick(config);
      writeFileSync(aliveFile, String(Date.now()), { mode: 0o600 });
      const removed = await removeEnded(config.pool);
      if (removed) console.info(JSON.stringify({ endedSharingRecordsRemoved: removed }));
      const old = await removeOldHistory(config.pool);
      if (old) console.info(JSON.stringify({ oldHistoryRemoved: old }));
      // State changes and outcomes only: never an address, a link, a host or exception text.
      const line = JSON.stringify(result);
      const sentOne = result.invitationId ?? result.mergeMailId;
      if (sentOne || line !== last) console.info(line);
      last = line;
      if (sentOne) delay = 1000;
      if (result.state === 'mail_unavailable') delay = 60_000;
    } catch { console.error(JSON.stringify({ state: 'database_unavailable' })); }
    if (!stopping) await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, delay); });
  }
  await config.pool.end();
}

if (process.argv[1]?.endsWith('/mail-worker.js') || process.argv[1]?.endsWith('/mail-worker.ts')) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Mail worker failed to start'); process.exitCode = 1; });
}
