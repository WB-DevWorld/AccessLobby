import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';

export const REQUEST_BUDGET_CLASSES = [
  'auth-resolution', 'capability', 'private-read', 'expensive-export',
  'invitation-write', 'app-registration-write',
] as const;
export type RequestBudgetClass = typeof REQUEST_BUDGET_CLASSES[number];
export type AnonymousBudgetClass = 'auth-resolution' | 'capability';
export type PrivateBudgetClass = Exclude<RequestBudgetClass, AnonymousBudgetClass>;

export interface RequestBudgetLimit {
  readonly capacity: number;
  readonly refillPerMinute: number;
}
export interface RequestBudgetConfig {
  readonly maxBucketsPerClass: number;
  readonly idleTtlSeconds: number;
  readonly limits: Readonly<Record<RequestBudgetClass, RequestBudgetLimit>>;
}
/** Supply only the current durable person and client from verified API authentication. */
export interface VerifiedBudgetSubject {
  readonly personId: string;
  readonly clientId: string;
}
export type RequestBudgetDecision = Readonly<{ allowed: true }> | Readonly<{
  allowed: false;
  status: 429;
  error: 'request_budget_exceeded';
  retryAfterSeconds: number;
}>;

export class RequestBudgetConfigurationError extends Error {
  readonly code = 'invalid_request_budget_configuration';
  constructor() { super('Invalid request budget configuration'); }
}
export class RequestBudgetInputError extends Error {
  readonly code = 'invalid_request_budget_input';
  constructor() { super('Invalid request budget input'); }
}

const DEFAULT_LIMITS: Readonly<Record<RequestBudgetClass, RequestBudgetLimit>> = {
  'auth-resolution': { capacity: 600, refillPerMinute: 300 },
  capability: { capacity: 1200, refillPerMinute: 600 },
  'private-read': { capacity: 600, refillPerMinute: 300 },
  'expensive-export': { capacity: 12, refillPerMinute: 6 },
  'invitation-write': { capacity: 40, refillPerMinute: 20 },
  'app-registration-write': { capacity: 30, refillPerMinute: 10 },
};
const PREFIX = 'REQUEST_BUDGET_';
const ENV_NAMES: Record<RequestBudgetClass, string> = {
  'auth-resolution': 'AUTH_RESOLUTION', capability: 'CAPABILITY', 'private-read': 'PRIVATE_READ',
  'expensive-export': 'EXPENSIVE_EXPORT', 'invitation-write': 'INVITATION_WRITE',
  'app-registration-write': 'APP_REGISTRATION_WRITE',
};
const TOKEN_CREDITS = 60_000;
const ALLOW: RequestBudgetDecision = Object.freeze({ allowed: true });
const PERSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Validate and copy so later caller mutations cannot alter live policy. */
function configuration(value: RequestBudgetConfig): RequestBudgetConfig {
  if (!value || !integer(value.maxBucketsPerClass, 16, 20_000)
      || !integer(value.idleTtlSeconds, 60, 86_400) || !value.limits
      || Object.keys(value.limits).length !== REQUEST_BUDGET_CLASSES.length
      || Object.keys(value.limits).some(key => !REQUEST_BUDGET_CLASSES.includes(key as RequestBudgetClass))) {
    throw new RequestBudgetConfigurationError();
  }
  const limits = {} as Record<RequestBudgetClass, RequestBudgetLimit>;
  for (const name of REQUEST_BUDGET_CLASSES) {
    const limit = value.limits[name];
    if (!limit || !integer(limit.capacity, 1, 10_000) || !integer(limit.refillPerMinute, 1, 60_000)) {
      throw new RequestBudgetConfigurationError();
    }
    limits[name] = Object.freeze({ capacity: limit.capacity, refillPerMinute: limit.refillPerMinute });
  }
  return Object.freeze({ maxBucketsPerClass: value.maxBucketsPerClass,
    idleTtlSeconds: value.idleTtlSeconds, limits: Object.freeze(limits) });
}

export const DEFAULT_REQUEST_BUDGET_CONFIG: RequestBudgetConfig = configuration({
  maxBucketsPerClass: 4096, idleTtlSeconds: 900, limits: DEFAULT_LIMITS,
});

/** Unknown budget keys, zero/negative/fractional values and malformed integers fail startup. */
export function loadRequestBudgetConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RequestBudgetConfig {
  const known = new Set([`${PREFIX}MAX_BUCKETS_PER_CLASS`, `${PREFIX}IDLE_TTL_SECONDS`]);
  for (const name of REQUEST_BUDGET_CLASSES) {
    known.add(`${PREFIX}${ENV_NAMES[name]}_CAPACITY`);
    known.add(`${PREFIX}${ENV_NAMES[name]}_REFILL_PER_MINUTE`);
  }
  if (Object.keys(env).some(key => key.startsWith(PREFIX) && !known.has(key))) {
    throw new RequestBudgetConfigurationError();
  }
  const read = (key: string, fallback: number) => {
    const raw = env[key];
    if (raw === undefined) return fallback;
    if (!/^[1-9][0-9]*$/.test(raw)) throw new RequestBudgetConfigurationError();
    return Number(raw);
  };
  const limits = {} as Record<RequestBudgetClass, RequestBudgetLimit>;
  for (const name of REQUEST_BUDGET_CLASSES) {
    limits[name] = {
      capacity: read(`${PREFIX}${ENV_NAMES[name]}_CAPACITY`, DEFAULT_LIMITS[name].capacity),
      refillPerMinute: read(`${PREFIX}${ENV_NAMES[name]}_REFILL_PER_MINUTE`, DEFAULT_LIMITS[name].refillPerMinute),
    };
  }
  return configuration({ maxBucketsPerClass: read(`${PREFIX}MAX_BUCKETS_PER_CLASS`, 4096),
    idleTtlSeconds: read(`${PREFIX}IDLE_TTL_SECONDS`, 900), limits });
}

/**
 * Counters live in each API copy, so with several copies each keeps its share
 * and together they never allow more than the one limit. API_COPIES says how
 * many run beside each other; every limit keeps at least one request.
 */
export function shareRequestBudget(config: RequestBudgetConfig, copies: string | undefined = process.env.API_COPIES): RequestBudgetConfig {
  if (!copies) return config;
  if (!/^[1-9]$/.test(copies)) throw new RequestBudgetConfigurationError();
  const share = (value: number) => Math.max(1, Math.floor(value / Number(copies)));
  const limits = {} as Record<RequestBudgetClass, RequestBudgetLimit>;
  for (const name of REQUEST_BUDGET_CLASSES) {
    limits[name] = { capacity: share(config.limits[name].capacity), refillPerMinute: share(config.limits[name].refillPerMinute) };
  }
  return configuration({ ...config, limits });
}

/** Accept a server-established socket address, never a forwarding header or req.ip. */
function remoteIdentity(value: string | undefined): string {
  if (typeof value !== 'string' || value.length > 128) return 'unknown';
  const kind = isIP(value);
  if (kind === 4) return value;
  if (kind === 6) {
    try {
      const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
      const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
      if (mapped) {
        const high = Number.parseInt(mapped[1]!, 16), low = Number.parseInt(mapped[2]!, 16);
        return `${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`;
      }
      return canonical;
    } catch { /* Scoped/unusable addresses share a bounded conservative bucket. */ }
  }
  return 'unknown';
}

interface Bucket {
  credits: number;
  observedAt: number;
  lastTouched: number;
}
interface ClassState {
  buckets: Map<string, Bucket>;
  cursor?: MapIterator<[string, Bucket]>;
}
/** Socket-keyed failure buckets and verified-subject buckets of an anonymous
 * class use separate bounded tables, so hostile address churn on failed
 * credentials cannot fill the table that admits verified callers. */
type BudgetTable = RequestBudgetClass | `${AnonymousBudgetClass}:verified`;
const TABLES: readonly BudgetTable[] = [...REQUEST_BUDGET_CLASSES, 'auth-resolution:verified', 'capability:verified'];

function verifiedSubject(subject: VerifiedBudgetSubject): boolean {
  return Boolean(subject) && typeof subject.personId === 'string' && PERSON_ID.test(subject.personId)
    && typeof subject.clientId === 'string' && subject.clientId.length > 0
    && Buffer.byteLength(subject.clientId, 'utf8') <= 512 && !/[\u0000-\u0020\u007f]/.test(subject.clientId);
}

/**
 * In-memory and per instance: see shareRequestBudget for several copies. No global quota, durable ban, authorization decision,
 * subject logging or background timer. Call once per attempted classified operation.
 */
export class RequestBudgets {
  readonly #config: RequestBudgetConfig;
  readonly #now: () => number;
  readonly #key = randomBytes(32);
  readonly #states = new Map<BudgetTable, ClassState>();
  #observedAt = 0;

  constructor(config: RequestBudgetConfig = DEFAULT_REQUEST_BUDGET_CONFIG,
    options: Readonly<{ now?: () => number }> = {}) {
    this.#config = configuration(config);
    this.#now = options.now ?? (() => performance.now());
    for (const name of TABLES) this.#states.set(name, { buckets: new Map() });
  }

  /**
   * Socket-keyed anonymous work. HTTP integration charges this only for a
   * credential (bearer or peer-session capability) that FAILED verification, and
   * for the static public capability document; never for a verified request.
   */
  decideAnonymous(name: AnonymousBudgetClass, serverRemoteAddress: string | undefined): RequestBudgetDecision {
    if (name !== 'auth-resolution' && name !== 'capability') throw new RequestBudgetInputError();
    return this.#decide(name, name, ['remote', remoteIdentity(serverRemoteAddress)]);
  }

  /**
   * The same anonymous class after its credential verified: keyed by the durable
   * person and verified client in a table separate from socket failure buckets.
   */
  decideVerified(name: AnonymousBudgetClass, subject: VerifiedBudgetSubject): RequestBudgetDecision {
    if ((name !== 'auth-resolution' && name !== 'capability') || !verifiedSubject(subject)) {
      throw new RequestBudgetInputError();
    }
    return this.#decide(name, `${name}:verified`, ['person-client', subject.personId.toLowerCase(), subject.clientId]);
  }

  decidePrivate(name: PrivateBudgetClass, subject: VerifiedBudgetSubject): RequestBudgetDecision {
    if (!['private-read', 'expensive-export', 'invitation-write', 'app-registration-write'].includes(name)
        || !verifiedSubject(subject)) {
      throw new RequestBudgetInputError();
    }
    return this.#decide(name, name, ['person-client', subject.personId.toLowerCase(), subject.clientId]);
  }

  #time(): number {
    const raw = this.#now();
    if (!Number.isFinite(raw) || raw < 0 || !Number.isSafeInteger(Math.floor(raw))) {
      throw new RequestBudgetInputError();
    }
    this.#observedAt = Math.max(this.#observedAt, Math.floor(raw));
    return this.#observedAt;
  }

  #credits(bucket: Bucket, limit: RequestBudgetLimit, now: number): number {
    const maximum = limit.capacity * TOKEN_CREDITS;
    const missing = maximum - bucket.credits, elapsed = now - bucket.observedAt;
    // Cap before multiplication; all remaining arithmetic stays within safe integers.
    return elapsed >= Math.ceil(missing / limit.refillPerMinute)
      ? maximum : bucket.credits + elapsed * limit.refillPerMinute;
  }

  #prune(state: ClassState, limit: RequestBudgetLimit, now: number, makeRoom: boolean): void {
    const attempts = Math.min(makeRoom ? 64 : 8, state.buckets.size);
    for (let count = 0; count < attempts; count++) {
      state.cursor ??= state.buckets.entries();
      let next = state.cursor.next();
      if (next.done) {
        state.cursor = state.buckets.entries();
        next = state.cursor.next();
        if (next.done) return;
      }
      const [key, bucket] = next.value;
      if (this.#credits(bucket, limit, now) === limit.capacity * TOKEN_CREDITS
          && (makeRoom || now - bucket.lastTouched >= this.#config.idleTtlSeconds * 1000)) {
        state.buckets.delete(key);
        if (makeRoom && state.buckets.size < this.#config.maxBucketsPerClass) return;
      }
    }
  }

  #deny(retryAfterSeconds: number): RequestBudgetDecision {
    return Object.freeze({ allowed: false, status: 429, error: 'request_budget_exceeded', retryAfterSeconds });
  }

  #decide(name: RequestBudgetClass, table: BudgetTable, identity: readonly string[]): RequestBudgetDecision {
    const now = this.#time(), state = this.#states.get(table)!, limit = this.#config.limits[name];
    this.#prune(state, limit, now, false);
    const key = createHmac('sha256', this.#key).update(JSON.stringify([table, ...identity])).digest('hex');
    let bucket = state.buckets.get(key);
    if (!bucket) {
      if (state.buckets.size >= this.#config.maxBucketsPerClass) this.#prune(state, limit, now, true);
      if (state.buckets.size >= this.#config.maxBucketsPerClass) return this.#deny(60);
      bucket = { credits: limit.capacity * TOKEN_CREDITS, observedAt: now, lastTouched: now };
      state.buckets.set(key, bucket);
    }
    bucket.credits = this.#credits(bucket, limit, now);
    bucket.observedAt = now;
    bucket.lastTouched = now;
    if (bucket.credits < TOKEN_CREDITS) {
      return this.#deny(Math.max(1, Math.ceil((TOKEN_CREDITS - bucket.credits) / (limit.refillPerMinute * 1000))));
    }
    bucket.credits -= TOKEN_CREDITS;
    return ALLOW;
  }
}
