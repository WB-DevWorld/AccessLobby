import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { hasContactDetails } from './inviter-name.js';
import { mailLayout } from './mail-layout.js';
import type { MailMessage, SendMail } from './mail-sender.js';
import { countManagers, managersMissing } from './organization-managers.js';
import { secondOwnerDueSql } from './organization-owners.js';

/**
 * OWN-007. Emails to the owners of an organization before the dates of the two
 * owner rules: two owners (OWN-006), and from three people on two
 * administrators (OWN-004). One more when it is frozen, or can no longer add apps.
 */
export const ownerReminderPolicy = Object.freeze({
  /** Days before the date. A late start sends only the nearest one, never a pile. */
  ownersDays: [60, 30, 14, 7, 1],
  managersDays: [30, 14, 7, 1],
  /** After the date has passed, the last email is still worth sending for this long. */
  lateDays: 14,
});

export interface OwnerReminder {
  organizationId: string; organizationName: string; email: string; frozen: boolean;
  secondOwner: { owners: number; dueAt: Date } | null; managers: { missing: number; dueAt: Date } | null;
}
const day = (value: Date) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(value);

/** A name with a link or an address in it is left out, so nobody can send their own message through our email. */
export function ownerReminderMail(row: OwnerReminder, webOrigin: string, now = Date.now()): MailMessage {
  const named = !hasContactDetails(row.organizationName), name = named ? row.organizationName : 'Your organization';
  const why = ['A second owner is another person who is accountable for the organization’s account if something happens to you. That protects the organization and its customers.',
    'This is about the account only. It does not make anyone a legal owner or cofounder.'];
  const before: string[] = [], passed = !!row.managers && row.managers.dueAt.getTime() <= now;
  let title: string;
  if (row.frozen) {
    title = `${name} is frozen until it has a second owner`;
    before.push(`The time to add a second owner has passed. Nobody can work for ${named ? name : 'it'} or change anything there now.`,
      'To end this, make somebody an owner: a member who is there already, or someone you invite. Then everything works again at once.',
      'Nothing was deleted. The apps that belong to the organization keep running for the people who use them.', ...why);
  } else {
    const first = [row.secondOwner?.dueAt, passed ? undefined : row.managers?.dueAt].filter(at => !!at).sort((a, b) => a.getTime() - b.getTime())[0];
    title = row.secondOwner ? `${name} needs a second owner by ${day(row.secondOwner.dueAt)}`
      : passed ? `${name} cannot add apps until it has enough administrators` : `${name} needs more administrators by ${day(first!)}`;
    before.push('Still missing:');
    const owners = row.secondOwner && { at: row.secondOwner.dueAt, text: `${row.secondOwner.owners ? 'A second owner' : 'Two owners who can sign in'}, by ${day(row.secondOwner.dueAt)}. If not, the organization is frozen that day: nobody can work for it or change anything there until it has ${row.secondOwner.owners ? 'one' : 'them'}.` };
    const missing = row.managers?.missing === 1 ? 'One more administrator' : `${row.managers?.missing} more administrators`;
    const managers = row.managers && { at: row.managers.dueAt, text: (passed ? `${missing}. Until then the organization cannot add apps. Everything else keeps working.`
      : `${missing}, by ${day(row.managers.dueAt)}. If not, the organization cannot add apps until it has enough.`) +
      (row.secondOwner ? ' A new owner counts as one of them, unless they are an administrator already.' : '') };
    before.push(...[owners, managers].filter(item => !!item).sort((a, b) => a.at.getTime() - b.at.getTime()).map(item => item.text));
    if (row.secondOwner) before.push(...why);
  }
  const layout = mailLayout({ title, before, button: { label: row.frozen ? 'Add a second owner' : 'See what to do', link: new URL(`/organizations/${row.organizationId}`, webOrigin).href }, after: [],
    note: 'You get this because you own this organization on AccessLobby. Dates are in UTC. The emails stop once nobody is missing.' });
  return { to: row.email, subject: title, ...layout, messageId: `owner-reminder-${randomUUID()}` };
}

/** SQL: which email is due for a date, as one comparable value, or null. A date that moved counts as new. */
const mark = (due: string, days: readonly number[]) => `(CASE WHEN ${due}>clock_timestamp()
  THEN (SELECT extract(epoch FROM ${due})::bigint||':'||min(near) FROM unnest(ARRAY[${days.join()}]) near WHERE ${due}<=clock_timestamp()+make_interval(days=>near)) END)`;
const passedMark = (at: string) => `(CASE WHEN ${at}<=clock_timestamp() AND ${at}>clock_timestamp()-interval '${ownerReminderPolicy.lateDays} days' THEN extract(epoch FROM ${at})::bigint||':0' END)`;
const ownsSomething = (person: string) => `EXISTS(SELECT 1 FROM organization_memberships m WHERE m.person_id=${person} AND m.role='owner' AND m.status='active')`;
/** For the person's own sign-in: whether an address is kept for them, and if not, whether it should be. */
export const ownsOrganizationSql = ownsSomething;

/** An address is kept only while its person owns an organization. */
export async function removeUnusedOwnerAddresses(pool: Pool): Promise<number> {
  await pool.query(`DELETE FROM organization_owner_reminders r WHERE r.sent_at<clock_timestamp()-interval '1 day' AND NOT EXISTS(SELECT 1 FROM organization_memberships m
    WHERE m.organization_id=r.organization_id AND m.person_id=r.person_id AND m.role='owner' AND m.status='active')`);
  return (await pool.query(`DELETE FROM organization_owner_addresses a WHERE NOT ${ownsSomething('a.person_id')}`)).rowCount ?? 0;
}

interface Due { person_id: string; email: string; attempts: number; organization_id: string; name: string; frozen: boolean; owners: number;
  owners_due: Date | null; managers_due: Date | null; owners_mark: string | null; managers_mark: string | null }

/** At most one email, or null when none is due. The attempt is recorded before sending, as for the other emails. */
export async function sendOwnerReminder(pool: Pool, send: SendMail, webOrigin: string, limits: { maxAttempts: number; perAddressPerDay: number; retryMinutes: readonly number[] }):
Promise<'sent' | 'failed' | 'retry' | 'unavailable' | null> {
  const { maxAttempts, perAddressPerDay, retryMinutes } = limits;
  // While an operator has suspended an organization nobody can be named there, so nobody is asked to.
  const row = (await pool.query<Due>(`UPDATE organization_owner_addresses q SET attempts=q.attempts+1,try_after=clock_timestamp()+interval '5 minutes'
    FROM (SELECT a.person_id,d.* FROM organization_owner_addresses a JOIN persons p ON p.id=a.person_id AND p.status='active'
        JOIN organization_memberships m ON m.person_id=a.person_id AND m.role='owner' AND m.status='active'
        JOIN organizations o ON o.id=m.organization_id AND organization_takes_people(o.id)
        CROSS JOIN LATERAL (SELECT ${secondOwnerDueSql} AS due) s
        CROSS JOIN LATERAL (SELECT o.id AS organization_id,o.name,o.owners_frozen_at IS NOT NULL AS frozen,organization_working_owners(o.id) AS owners,
          s.due AS owners_due,o.managers_due_at AS managers_due,
          CASE WHEN o.owners_frozen_at IS NOT NULL THEN ${passedMark('o.owners_frozen_at')} ELSE ${mark('s.due', ownerReminderPolicy.ownersDays)} END AS owners_mark,
          CASE WHEN o.owners_frozen_at IS NULL THEN COALESCE(${mark('o.managers_due_at', ownerReminderPolicy.managersDays)},${passedMark('o.managers_due_at')}) END AS managers_mark) d
        LEFT JOIN organization_owner_reminders r ON r.organization_id=o.id AND r.person_id=a.person_id
        WHERE a.failed_at IS NULL AND a.try_after<=clock_timestamp() AND a.attempts<$1
          AND (d.owners_mark IS NOT NULL AND d.owners_mark IS DISTINCT FROM r.owners_mark OR d.managers_mark IS NOT NULL AND d.managers_mark IS DISTINCT FROM r.managers_mark)
          AND (SELECT count(*) FROM organization_owner_reminders t WHERE t.person_id=a.person_id AND t.sent_at>clock_timestamp()-interval '1 day')<$2
        -- The nearest freeze goes first.
        ORDER BY s.due NULLS LAST,a.person_id,o.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED) next
    WHERE q.person_id=next.person_id RETURNING q.email,q.attempts,next.*`, [maxAttempts, perAddressPerDay])).rows[0];
  if (!row) {
    // A worker that stopped during its last attempt.
    await pool.query('UPDATE organization_owner_addresses SET failed_at=clock_timestamp() WHERE failed_at IS NULL AND attempts>=$1 AND try_after<=clock_timestamp()', [maxAttempts]);
    return null;
  }
  const db = await pool.connect();
  let missing = 0;
  try { missing = managersMissing(await countManagers(db, row.organization_id)); } finally { db.release(); }
  const outcome = await send(ownerReminderMail({ organizationId: row.organization_id, organizationName: row.name, email: row.email, frozen: row.frozen,
    secondOwner: row.owners_due && { owners: row.owners, dueAt: row.owners_due },
    managers: row.managers_due && missing ? { missing, dueAt: row.managers_due } : null }, webOrigin));
  // The address may have changed while this email was on its way.
  const mine = 'WHERE person_id=$1 AND email=$2', key = [row.person_id, row.email];
  if (outcome === 'unavailable') {
    await pool.query(`UPDATE organization_owner_addresses SET attempts=attempts-1,try_after=clock_timestamp()+interval '1 minute' ${mine} AND attempts>0`, key);
    return outcome;
  }
  if (outcome === 'sent') {
    await pool.query(`INSERT INTO organization_owner_reminders(organization_id,person_id,owners_mark,managers_mark) VALUES($1,$2,$3,$4)
      ON CONFLICT (organization_id,person_id) DO UPDATE SET owners_mark=EXCLUDED.owners_mark,managers_mark=EXCLUDED.managers_mark,sent_at=clock_timestamp()`,
    [row.organization_id, row.person_id, row.owners_mark, row.managers_mark]);
    await pool.query(`UPDATE organization_owner_addresses SET attempts=0,try_after=clock_timestamp() ${mine}`, key);
    return 'sent';
  }
  const final = outcome === 'refused' || row.attempts >= maxAttempts;
  await pool.query(`UPDATE organization_owner_addresses SET failed_at=CASE WHEN $3 THEN clock_timestamp() END,try_after=clock_timestamp()+make_interval(mins=>$4) ${mine}`,
    [...key, final, final ? 0 : retryMinutes[row.attempts - 1]!]);
  return final ? 'failed' : 'retry';
}
