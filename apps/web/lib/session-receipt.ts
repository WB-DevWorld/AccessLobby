import { createHash } from 'node:crypto';
import { clientId, unseal } from './oidc';

export const peerSessionContract = 'accesslobby.peer-session.v0.1';
export const webReceiptSessionContract = 'accesslobby.web-receipt-session.v0.1';
const CHECK_MS = 30_000;
const GRACE_MS = 90_000;
const STATUS_TIMEOUT_MS = 5_000;
const MAX_TRACKED_RECEIPTS = 2_048;

export type SessionReceipt = Readonly<{
  contract: typeof peerSessionContract;
  receipt: string;
  expiresAt: number;
  checkAfterSeconds: 30;
  offlineGraceSeconds: 90;
}>;
export type ProtectedSession =
  | Readonly<{ state: 'active'; accessToken: string }>
  | Readonly<{ state: 'signed-out' }>
  | Readonly<{ state: 'unavailable' }>;
type ReceiptState = 'active' | 'signed-out' | 'unavailable';
type NormalizedWebSession = Readonly<{
  accessToken: string;
  issuedAt: number;
  expiresAt: number;
  peerSession?: SessionReceipt;
  receiptCheckedAt?: number;
}>;
type Entry = {
  expiresAt: number;
  lastSuccess: number;
  nextAttempt: number;
  lastObserved: number;
  denied: boolean;
  pending?: Promise<void>;
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const epoch = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

async function boundedStatusJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('invalid_session_status');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 4096) {
        void reader.cancel().catch(() => {});
        throw new Error('invalid_session_status');
      }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}

/** Absence is the only legacy fallback. Present invalid data must abort the login. */
export function negotiatedSessionReceipt(value: unknown, now: number, sessionExpiresAt: number): SessionReceipt | undefined {
  if (!record(value)) throw new Error('invalid_session_receipt');
  if (!Object.hasOwn(value, 'peerSession')) return undefined;
  return validatedSessionReceipt(value.peerSession, now, sessionExpiresAt);
}

function validatedSessionReceipt(value: unknown, now: number, sessionExpiresAt: number): SessionReceipt {
  if (!record(value) || value.contract !== peerSessionContract ||
      typeof value.receipt !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.receipt) ||
      !epoch(value.expiresAt) || value.expiresAt <= now || value.expiresAt > now + 3600 ||
      value.expiresAt > sessionExpiresAt || value.checkAfterSeconds !== 30 || value.offlineGraceSeconds !== 90) {
    throw new Error('invalid_session_receipt');
  }
  // Only the capability and understood policy enter the sealed cookie.
  return { contract: peerSessionContract, receipt: value.receipt, expiresAt: value.expiresAt,
    checkAfterSeconds: 30, offlineGraceSeconds: 90 };
}

/** Receipt-aware cookies must fail closed when read by a pre-receipt release. */
export function webSessionPayload(accessToken: string, peerSession?: SessionReceipt, receiptCheckedAt?: number): Record<string, unknown> {
  if (typeof accessToken !== 'string' || !accessToken) throw new Error('invalid_web_session');
  if (peerSession === undefined) {
    if (receiptCheckedAt !== undefined) throw new Error('invalid_web_session');
    return { accessToken };
  }
  if (!epoch(receiptCheckedAt)) throw new Error('invalid_web_session');
  return { receiptSession: { contract: webReceiptSessionContract, accessToken, peerSession, receiptCheckedAt } };
}

/** Normalize only authenticated decrypted payloads; malformed envelopes never use legacy fallback. */
export function normalizeWebSession(payload: unknown, now = Math.floor(Date.now() / 1000)): NormalizedWebSession | null {
  if (!record(payload) || !epoch(payload.iat) || payload.iat > now || !epoch(payload.exp) || payload.exp <= now) return null;
  if (Object.hasOwn(payload, 'receiptSession')) {
    // Mixed formats are ambiguous, and would expose a usable token to old code.
    if (['accessToken', 'peerSession', 'receiptCheckedAt'].some(key => Object.hasOwn(payload, key))) return null;
    const envelope = payload.receiptSession;
    if (!record(envelope) || envelope.contract !== webReceiptSessionContract ||
        typeof envelope.accessToken !== 'string' || !envelope.accessToken || !epoch(envelope.receiptCheckedAt) ||
        envelope.receiptCheckedAt > payload.iat) return null;
    let peerSession: SessionReceipt;
    try { peerSession = validatedSessionReceipt(envelope.peerSession, now, payload.exp); } catch { return null; }
    if (peerSession.expiresAt > envelope.receiptCheckedAt + 3600) return null;
    return { accessToken: envelope.accessToken, issuedAt: payload.iat, expiresAt: payload.exp,
      peerSession, receiptCheckedAt: envelope.receiptCheckedAt };
  }
  // Only genuinely unnegotiated historical cookies retain the old token shape.
  if (Object.hasOwn(payload, 'peerSession') || Object.hasOwn(payload, 'receiptCheckedAt') ||
      typeof payload.accessToken !== 'string' || !payload.accessToken) return null;
  return { accessToken: payload.accessToken, issuedAt: payload.iat, expiresAt: payload.exp };
}

const receiptKey = (receipt: SessionReceipt, apiBase: string, client: string) =>
  createHash('sha256').update(JSON.stringify([apiBase, client, receipt.receipt])).digest('hex');

/**
 * Server-only, bounded receipt checks. A cold worker checks immediately. Only an
 * active status advances lastSuccess; the sealed /me check is the cold-worker
 * outage baseline. Protected reads never write cookies, so late requests cannot
 * restore an ended session or delete a fresh login. Restarts can shorten grace,
 * never start another 90s.
 * Each tracked receipt has one in-flight check and at most one attempt per 30s.
 * Full capacity fails unavailable until entries expire rather than evicting a
 * live entry and allowing repeated misses to create unbounded status traffic.
 */
export class SessionReceiptVerifier {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly now: () => number = Date.now,
    private readonly capacity = MAX_TRACKED_RECEIPTS,
  ) {}

  async check(receipt: SessionReceipt, issuedAt: number, sessionExpiresAt: number, apiBase: string, client: string): Promise<ReceiptState> {
    const cutoff = Math.min(receipt.expiresAt, sessionExpiresAt) * 1000;
    if (this.now() >= cutoff) return 'signed-out';
    const key = receiptKey(receipt, apiBase, client);
    let entry = this.entries.get(key);
    if (!entry) {
      const now = this.now();
      for (const [oldKey, old] of this.entries) if (old.expiresAt <= now) this.entries.delete(oldKey);
      if (this.entries.size >= this.capacity) return 'unavailable';
      entry = { expiresAt: cutoff, lastSuccess: issuedAt * 1000, nextAttempt: 0,
        lastObserved: Math.max(now, issuedAt * 1000), denied: false };
      this.entries.set(key, entry);
    }
    // Never relax a cutoff when a capability appears in another sealed cookie.
    entry.expiresAt = Math.min(entry.expiresAt, cutoff);
    if (entry.denied || this.now() >= entry.expiresAt) return 'signed-out';
    if (this.now() < entry.lastObserved || this.now() < entry.lastSuccess) return 'unavailable';
    entry.lastObserved = this.now();
    if (entry.pending) await entry.pending;
    else if (this.now() >= entry.nextAttempt) {
      const started = this.now();
      entry.nextAttempt = started + CHECK_MS;
      const current = entry;
      current.pending = this.attempt(receipt, apiBase, client, current, started);
      try { await current.pending; } finally { current.pending = undefined; }
    }
    if (entry.denied || this.now() >= entry.expiresAt) return 'signed-out';
    if (this.now() < entry.lastObserved || this.now() < entry.lastSuccess) return 'unavailable';
    entry.lastObserved = this.now();
    return this.now() < entry.lastSuccess + GRACE_MS ? 'active' : 'unavailable';
  }

  /** Signing out ends the receipt here at once, so no copy of its cookie opens anything. */
  end(receipt: SessionReceipt, sessionExpiresAt: number, apiBase: string, client: string): void {
    const cutoff = Math.min(receipt.expiresAt, sessionExpiresAt) * 1000, now = this.now();
    if (now >= cutoff) return;
    const key = receiptKey(receipt, apiBase, client);
    const entry = this.entries.get(key);
    if (entry) { entry.denied = true; return; }
    for (const [oldKey, old] of this.entries) if (old.expiresAt <= now) this.entries.delete(oldKey);
    // Stored even at capacity: a sign-out must not be dropped, and it causes no status traffic.
    this.entries.set(key, { expiresAt: cutoff, lastSuccess: 0, nextAttempt: cutoff, lastObserved: now, denied: true });
  }

  private async attempt(receipt: SessionReceipt, apiBase: string, client: string, entry: Entry, started: number) {
    try {
      const response = await this.fetcher(`${apiBase.replace(/\/$/, '')}/v1/peer-sessions/status`, {
        method: 'POST', headers: { authorization: `PeerSession ${receipt.receipt}`, 'x-accesslobby-client-id': client },
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      if (response.status === 401) { entry.denied = true; return; }
      if (response.status !== 200) return;
      const value = await boundedStatusJson(response);
      if (!record(value) || value.contract !== peerSessionContract || typeof value.active !== 'boolean' ||
          value.expiresAt !== receipt.expiresAt || value.checkAfterSeconds !== 30) return;
      if (!value.active) { entry.denied = true; return; }
      if (this.now() < started) return;
      entry.lastSuccess = Math.max(entry.lastSuccess, started);
    } catch {
      // Network/invalid status data cannot extend the last confirmed baseline.
    }
  }
}

const shared = globalThis as typeof globalThis & { __accessLobbyWebReceiptVerifier?: SessionReceiptVerifier };
const verifier = shared.__accessLobbyWebReceiptVerifier ??= new SessionReceiptVerifier();

/** End a signed-out session on this server. Nothing to do for a cookie that no longer opens anything. */
export async function endWebSession(cookie: string | undefined, target: SessionReceiptVerifier = verifier): Promise<void> {
  const apiBase = process.env.API_INTERNAL_URL;
  if (!cookie || !apiBase) return;
  // Never a reason to stop a sign-out: the browser's cookies must still go.
  try {
    const session = normalizeWebSession(await unseal(cookie));
    if (session?.peerSession) target.end(session.peerSession, session.expiresAt, apiBase, clientId());
  } catch { /* An unreadable cookie carries no session. */ }
}

/** Read only an authenticated encrypted server cookie; never return its receipt. */
export async function protectedWebSession(
  cookie: string | undefined,
  options: { apiBase?: string; client?: string; verifier?: SessionReceiptVerifier; now?: () => number } = {},
): Promise<ProtectedSession> {
  if (!cookie) return { state: 'signed-out' };
  let payload;
  try { payload = await unseal(cookie); } catch { return { state: 'signed-out' }; }
  const now = Math.floor((options.now ?? Date.now)() / 1000);
  const session = normalizeWebSession(payload, now);
  if (!session) return { state: 'signed-out' };
  if (!session.peerSession) return { state: 'active', accessToken: session.accessToken };
  const apiBase = options.apiBase ?? process.env.API_INTERNAL_URL;
  if (!apiBase) return { state: 'unavailable' };
  let client: string;
  try { client = options.client ?? clientId(); } catch { return { state: 'unavailable' }; }
  const state = await (options.verifier ?? verifier).check(session.peerSession, session.receiptCheckedAt!, session.expiresAt, apiBase, client);
  return state === 'active' ? { state, accessToken: session.accessToken } : { state };
}
