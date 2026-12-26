import { adminContract, adminUuid } from './admin-model';
import { actionNotSavedRedirect } from './auth-return';
import { operatorStepUpDenied } from './operator-step-up-remedy';
import { validPersonReference, validPersonVersion } from './person-controls-model';
import { error, exactFields, gate, redirect, type Dependencies } from './platform-governance-action';

/** AIC-001: the operators' page about AI: is it healthy, what did it spend, which texts did it write. */
export const aiStates = ['waiting', 'writing', 'written', 'failed'] as const;
export type AiState = typeof aiStates[number];
export const aiStateLabels: Record<AiState, string> = { waiting: 'Waiting', writing: 'Being written', written: 'Done', failed: 'Failed' };
const writerStates = ['not_running', 'not_set_up', 'key_not_usable', 'switched_off', 'month_limit', 'limited', 'idle', 'writing'] as const;
type WriterState = typeof writerStates[number];
export type AiDescription = { applicationId: string; name: string; clientId: string; state: AiState; listed: boolean; origin: 'ai' | 'accepted' | 'owner' | null;
  attempts: number; reason: string | null; nextTryAt: string | null; costMicros: number };
export type AiView = {
  setting: { enabled: boolean; monthlyLimitUsd: number; ceilingUsd: number; version: string; reference: string | null; changedAt: string | null };
  spending: { monthMicros: number; reserveMicros: number };
  writer: { state: WriterState; seenAt: string | null; dailyLimit: number | null; startedToday: number; problem: string | null; problemAt: string | null };
  counts: Record<AiState, number>; descriptions: AiDescription[]; nextCursor: string | null;
};

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const code = (value: unknown) => value === null || (typeof value === 'string' && /^[a-z_]{1,60}$/.test(value));
const orNull = (check: (value: unknown) => boolean, value: unknown) => value === null || check(value);

export function parseAiSetting(value: unknown): AiView['setting'] | null {
  const s = record(value) && value.contract === adminContract ? value.setting : null;
  return record(s) && typeof s.enabled === 'boolean' && count(s.monthlyLimitUsd) && count(s.ceilingUsd) && s.monthlyLimitUsd >= 1 && s.monthlyLimitUsd <= s.ceilingUsd &&
    validPersonVersion(s.version) && orNull(validPersonReference, s.reference) && orNull(date, s.changedAt)
    ? { enabled: s.enabled, monthlyLimitUsd: s.monthlyLimitUsd, ceilingUsd: s.ceilingUsd, version: s.version, reference: s.reference as string | null, changedAt: s.changedAt as string | null } : null;
}

export function parseAiView(value: unknown): AiView | null {
  const setting = parseAiSetting(value);
  if (!setting || !record(value)) return null;
  const { spending: s, writer: w, counts: c, descriptions, nextCursor } = value;
  if (!record(s) || !count(s.monthMicros) || !count(s.reserveMicros) || !record(w) || !writerStates.includes(w.state as WriterState) || !orNull(date, w.seenAt) ||
      !orNull(count, w.dailyLimit) || !count(w.startedToday) || !code(w.problem) || !orNull(date, w.problemAt) ||
      !record(c) || !aiStates.every(state => count(c[state])) || !Array.isArray(descriptions) || descriptions.length > 25 || !orNull(adminUuid, nextCursor)) return null;
  if (!descriptions.every(d => record(d) && adminUuid(d.applicationId) && typeof d.name === 'string' && typeof d.clientId === 'string' && aiStates.includes(d.state as AiState) &&
      typeof d.listed === 'boolean' && [null, 'ai', 'accepted', 'owner'].includes(d.origin as string | null) && count(d.attempts) && code(d.reason) && orNull(date, d.nextTryAt) && count(d.costMicros))) return null;
  return { setting, spending: s as AiView['spending'], writer: w as AiView['writer'], counts: c as AiView['counts'], descriptions: descriptions as AiDescription[], nextCursor: nextCursor as string | null };
}

/** Whole cents, rounded up, so the page never shows less than was spent. */
export const dollars = (micros: number) => `$${(Math.ceil(micros / 10_000) / 100).toFixed(2)}`;

const providerProblems: Record<string, string> = {
  provider_refused_key: 'The AI provider refused the key. Check that ANTHROPIC_API_KEY in Dokploy is current.',
  provider_no_credit: 'The AI provider account has no credit left. Add credit in the Claude Console.',
  provider_rate_limit: 'The AI provider asked us to slow down.',
  provider_overloaded: 'The AI provider was too busy to answer.',
  provider_unavailable: 'The AI provider could not be reached or answered with an error.',
};

/** What is happening, and what to do about it if anything. */
export function aiHealth({ setting, writer, counts }: AiView): { tone: 'success' | 'warning' | 'neutral'; label: string; detail: string } {
  if (!setting.enabled) return { tone: 'neutral', label: 'Off', detail: 'AI writes nothing. Waiting apps keep their place. A text already being written is finished.' };
  switch (writer.state) {
    case 'not_running': return { tone: 'warning', label: 'Not running', detail: 'The writer has not reported for over three minutes. Check the description-writer service in Dokploy.' };
    case 'not_set_up': return { tone: 'neutral', label: 'Not set up', detail: 'There is no AI key, so nothing is written or spent. The owner adds ANTHROPIC_API_KEY in Dokploy.' };
    case 'key_not_usable': return { tone: 'warning', label: 'Key not usable', detail: 'ANTHROPIC_API_KEY in Dokploy is not a complete key. Enter it again and redeploy.' };
    case 'switched_off': return { tone: 'warning', label: 'Starting', detail: 'The writer has not picked up the new setting yet. It checks about every 30 seconds.' };
    case 'month_limit': return { tone: 'warning', label: 'Monthly limit reached', detail: 'Waiting apps continue on the first of next month (UTC), or when the limit is raised.' };
  }
  const problem = writer.problem && (providerProblems[writer.problem] ?? 'The AI provider had a problem.');
  if (problem) return { tone: 'warning', label: 'Problem at the AI provider', detail: `${problem} Apps keep their place and are tried again after six hours.` };
  if (writer.state === 'limited') return { tone: 'success', label: 'On, done for today', detail: `The writer started ${writer.startedToday} texts in the last 24 hours. Its daily limit is ${writer.dailyLimit}.` };
  if (writer.state === 'writing') return { tone: 'success', label: 'On, writing now', detail: 'One text is being written. This can take several minutes.' };
  return { tone: 'success', label: 'On', detail: counts.waiting ? 'Waiting apps are taken one at a time, once they are due and publicly listed.' : 'Nothing is waiting.' };
}

const reasons: Record<string, string> = {
  refused: 'The AI declined to write about this app.',
  unfinished: 'The answer was cut off.',
  invalid_answer: 'The answer could not be used.',
  not_enough_sources: 'Too little about this app could be confirmed on public pages.',
  interrupted: 'The writer stopped before it was finished.',
  not_needed: 'The owner wrote their own text.',
  unexpected: 'An unexpected error stopped it.',
};
export function aiDescriptionNote(row: AiDescription): string {
  if (row.state === 'written') return row.origin === 'ai' ? 'Published with the label “Written by AI”.' : row.origin === 'accepted' ? 'The owner accepted the AI text.' : 'The owner wrote or removed the text.';
  if (row.state === 'writing') return 'In progress.';
  const why = row.reason ? reasons[row.reason] ?? providerProblems[row.reason] ?? 'It could not be written.' : '';
  if (row.state === 'failed') return why || 'It could not be written.';
  return `${why ? `${why} ` : ''}${row.listed ? row.attempts ? `Tried ${row.attempts} of 3 times.` : 'In the queue.' : 'Waits until the owner lists the app again.'}`;
}

export function parseAiPageQuery(source: Record<string, string | string[] | undefined>): { state: AiState | null; after: string | null } | null {
  const { state, after } = source;
  if (Object.keys(source).some(key => !['state', 'after'].includes(key) && source[key] !== undefined) || (state && !aiStates.includes(state as AiState)) || (after && !adminUuid(after))) return null;
  return { state: state as AiState || null, after: after as string || null };
}
export const aiQueryString = (query: { state: AiState | null; after?: string | null }) => {
  const params = new URLSearchParams({ ...query.state && { state: query.state }, ...query.after && { after: query.after } }).toString();
  return params && `?${params}`;
};

export const aiNotices: Record<string, string> = {
  saved: 'Saved. The writer follows this within about 30 seconds.',
  retried: 'Queued again. The writer takes it when the switch and limits allow.',
  unchanged: 'Nothing changed: that is already the saved state.',
  operator_step_up_required: 'This needs a fresh second sign-in step. Verify access, then submit again.',
  stale_ai_change: 'The setting changed after this page loaded. Nothing was saved. Review it and try again.',
  invalid_ai_change: 'Check the limit and the change reference, then try again.',
  ai_limit_out_of_range: 'The limit must be a whole number of dollars, from 1 up to the ceiling shown.',
  description_not_failed: 'That text is no longer marked as failed, so nothing was queued.',
  description_not_found: 'That app has no AI text to try again.',
  unavailable: 'The result could not be confirmed. Reload the page before retrying.',
};
const page = '/admin/ai';

async function send(request: () => Promise<Response>, expectedOrigin: string, confirmed: (body: Row) => string | null) {
  let notice = 'unavailable';
  try {
    const response = await request();
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const body = await response.json().catch(() => ({})) as Row & { error?: string };
    if (operatorStepUpDenied(response.status, body)) notice = 'operator_step_up_required';
    else if (response.ok) notice = confirmed(body) ?? 'unavailable';
    else if (typeof body.error === 'string' && Object.hasOwn(aiNotices, body.error)) notice = body.error;
    else if (response.status === 403) return error('Platform administrator access required', 403);
  } catch { /* Uncertain; the page shows the current saved state. */ }
  return redirect(`${page}?notice=${encodeURIComponent(notice)}`, expectedOrigin);
}

export async function handleAiChange(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  const form = await gate(request, expectedOrigin, dependencies, page, access => access.capabilities.manageRegistration === true);
  if (form instanceof Response) return form;
  if (!exactFields(form, ['enabled', 'monthlyLimitUsd', 'reference', 'expectedVersion'])) return error('Invalid AI change', 400);
  const choice = form.get('enabled'), limit = form.get('monthlyLimitUsd') ?? '', reference = form.get('reference')?.trim(), expectedVersion = form.get('expectedVersion');
  if ((choice !== 'true' && choice !== 'false') || !/^[1-9][0-9]{0,3}$/.test(limit) || !validPersonReference(reference) || !validPersonVersion(expectedVersion)) return error('Invalid AI change', 400);
  const enabled = choice === 'true', monthlyLimitUsd = Number(limit);
  return send(() => dependencies.api('/v1/admin/ai', { method: 'POST', body: { enabled, monthlyLimitUsd, reference, expectedVersion } }), expectedOrigin, body => {
    // Only what was asked for is reported as saved.
    const saved = parseAiSetting(body);
    return saved?.enabled === enabled && saved.monthlyLimitUsd === monthlyLimitUsd && typeof body.changed === 'boolean' ? body.changed ? 'saved' : 'unchanged' : null;
  });
}

export async function handleAiRetry(request: Request, expectedOrigin: string, dependencies: Dependencies) {
  const form = await gate(request, expectedOrigin, dependencies, page, access => access.capabilities.manageRegistration === true);
  if (form instanceof Response) return form;
  const applicationId = form.get('applicationId');
  if (!exactFields(form, ['applicationId']) || !adminUuid(applicationId)) return error('Invalid retry', 400);
  return send(() => dependencies.api(`/v1/admin/ai/descriptions/${applicationId.toLowerCase()}/retry`, { method: 'POST', body: { reference: 'ai-page-try-again' } }), expectedOrigin,
    body => body.contract === adminContract && body.applicationId === applicationId.toLowerCase() && typeof body.changed === 'boolean' ? body.changed ? 'retried' : 'unchanged' : null);
}
