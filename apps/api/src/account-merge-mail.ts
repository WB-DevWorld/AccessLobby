import type { Pool } from 'pg';
import { mailLayout } from './mail-layout.js';
import type { MailMessage, SendMail } from './mail-sender.js';
import { mergePolicy } from './account-merge.js';

/**
 * MRG-001. The emails that warn both accounts. They name no organization, app
 * or other account: whoever reads the mailbox may not be the person asking.
 */
type Kind = 'waiting' | 'merged' | 'stopped' | 'undone';
interface MailRow { id: string; kind: Kind; email: string; attempts: number; closing: boolean; wait_ends_at: Date; undo_until: Date | null }
const maxAttempts = 5;
const day = (value: Date) => `${new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(value)} UTC`;

export function mergeMail(row: MailRow, webOrigin: string): MailMessage {
  const { closing } = row, link = new URL('/accounts/merge', webOrigin).href;
  const text: Record<Kind, { title: string; lines: string[]; button: string; note: string }> = {
    waiting: { title: 'Two AccessLobby accounts will be joined',
      lines: [`Someone signed in to this account and to another AccessLobby account, and asked to join the two. ${closing ? 'This account will close.' : 'This account stays.'}`,
        `This happens on ${day(row.wait_ends_at)}, unless it is stopped before then.${closing ? ' Before that, download the files you want to keep from your apps. They do not move.' : ''}`,
        'If this was not you, sign in and stop it now. Then change your password.'], button: 'Review or stop it',
      note: 'If you asked for this, you do not need to do anything.' },
    merged: { title: closing ? 'Your AccessLobby account was closed' : 'Your AccessLobby accounts were joined',
      lines: [closing ? 'This account was joined with another account of yours, and can no longer be used.' : 'Your other account was joined with this one, and can no longer be used.',
        `You can undo this until ${day(row.undo_until ?? row.wait_ends_at)}. After that, the closed account is deleted.`,
        closing ? 'If this was not you, sign in with this email address and undo it now.' : 'If something is wrong, sign in and undo it.'], button: 'See or undo it',
      note: 'Each app keeps its own data. What you had in an app with the closed account did not move.' },
    stopped: { title: 'Your AccessLobby accounts stay separate',
      lines: ['Joining two AccessLobby accounts was stopped. Nothing moved, and both accounts work as before.', 'Sign in to see why it was stopped.'], button: 'See what happened',
      note: 'If you did not ask to join accounts, change your password.' },
    undone: { title: 'Your AccessLobby accounts are separate again',
      lines: ['Joining your two accounts was undone. Both accounts can be used again.', 'You need to sign in again to the account that was closed.'], button: 'See what happened',
      note: 'If you did not undo this, change your password.' },
  };
  const mail = text[row.kind];
  return { to: row.email, subject: mail.title, messageId: `account-merge-${row.id}-${row.attempts}`,
    ...mailLayout({ title: mail.title, before: mail.lines, button: { label: mail.button, link }, after: [], note: mail.note }) };
}

/** At most one email. Null when none is waiting. The days to object count from the last warning that was really sent. */
export async function sendMergeMail(pool: Pool, send: SendMail, webOrigin: string, retryMinutes: readonly number[]): Promise<{ mailId: string; outcome: 'sent' | 'failed' | 'retry' | 'unavailable' } | null> {
  const row = (await pool.query<MailRow>(`UPDATE account_merge_mails q SET attempts=q.attempts+1,send_after=clock_timestamp()+interval '5 minutes'
    FROM (SELECT m.id,g.closing_person_id=m.person_id AS closing,g.wait_ends_at,g.undo_until FROM account_merge_mails m JOIN account_merges g ON g.id=m.merge_id
      WHERE m.delivery='queued' AND m.send_after<=clock_timestamp() AND m.attempts<$1 ORDER BY m.send_after,m.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED) next
    WHERE q.id=next.id RETURNING q.id,q.kind,q.email,q.attempts,next.closing,next.wait_ends_at,next.undo_until`, [maxAttempts])).rows[0];
  if (!row) {
    // A worker that stopped during its last attempt leaves a row nobody would pick up again.
    await pool.query("UPDATE account_merge_mails SET delivery='failed',email=NULL WHERE delivery='queued' AND attempts>=$1 AND send_after<=clock_timestamp()", [maxAttempts]);
    return null;
  }
  const outcome = await send(mergeMail(row, webOrigin));
  if (outcome === 'sent') {
    await pool.query(`WITH sent AS (UPDATE account_merge_mails SET delivery='sent',sent_at=clock_timestamp(),email=NULL WHERE id=$1 AND delivery='queued' RETURNING merge_id,kind)
      UPDATE account_merges g SET wait_ends_at=greatest(g.wait_ends_at,clock_timestamp()+make_interval(days=>$2)) FROM sent WHERE sent.kind='waiting' AND g.id=sent.merge_id AND g.status='waiting'`,
    [row.id, mergePolicy.objectDays]);
    return { mailId: row.id, outcome: 'sent' };
  }
  if (outcome === 'unavailable') {
    // The account's problem, not this email's: give the attempt back and wait.
    await pool.query("UPDATE account_merge_mails SET attempts=attempts-1,send_after=clock_timestamp()+interval '1 minute' WHERE id=$1 AND delivery='queued'", [row.id]);
    return { mailId: row.id, outcome };
  }
  const final = outcome === 'refused' || row.attempts >= maxAttempts;
  await pool.query("UPDATE account_merge_mails SET delivery=$2,email=CASE WHEN $2='failed' THEN NULL ELSE email END,send_after=clock_timestamp()+make_interval(mins=>$3) WHERE id=$1 AND delivery='queued'",
    [row.id, final ? 'failed' : 'queued', final ? 0 : retryMinutes[row.attempts - 1]!]);
  return { mailId: row.id, outcome: final ? 'failed' : 'retry' };
}
