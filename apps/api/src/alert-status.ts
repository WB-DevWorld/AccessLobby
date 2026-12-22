/** Coarse alarm state for the scheduled outside check (ADR 036).
 *
 * Counts this process's 5xx answers and the sign-in service's failed sign-ins
 * over the last half hour. The public answer is one word per check: no counts,
 * names, routes or thresholds. GitHub often runs the check hours late, so an
 * alarm that has ended is still reported, as "recent", for twelve hours. */
export const alertWindowMinutes = 30;
const minute = 60_000;
const rememberedMinutes = 12 * 60;
const maximumMetricsBytes = 4 * 1024 * 1024;

export type AlertState = 'ok' | 'recent' | 'unknown' | 'attention';
const severity: AlertState[] = ['ok', 'recent', 'unknown', 'attention'];

/** Events per minute for the alert window, and when they last reached the threshold. */
export class Alarm {
  private readonly minutes = new Map<number, number>();
  private lastRaised = -Infinity;
  constructor(private readonly threshold: number, private readonly now: () => number = Date.now) {}

  add(count = 1): void {
    const current = Math.floor(this.now() / minute);
    this.minutes.set(current, (this.minutes.get(current) ?? 0) + count);
    if (this.total() >= this.threshold) this.lastRaised = this.now();
  }

  state(): 'ok' | 'recent' | 'attention' {
    if (this.total() >= this.threshold) return 'attention';
    return this.now() - this.lastRaised < rememberedMinutes * minute ? 'recent' : 'ok';
  }

  total(): number {
    this.prune(Math.floor(this.now() / minute));
    return [...this.minutes.values()].reduce((sum, count) => sum + count, 0);
  }

  private prune(current: number): void {
    for (const at of this.minutes.keys()) if (at <= current - alertWindowMinutes) this.minutes.delete(at);
  }
}

/** Sum of failed sign-ins and failed app callbacks in Keycloak's event metrics.
 * Successful events carry an empty `error` tag. No events yet means no lines. */
export function failedSignIns(metrics: string, realm: string): number {
  let total = 0;
  for (const line of metrics.split('\n')) {
    const match = /^keycloak_user_events_total\{([^}]*)\}\s+([0-9.eE+]+)/.exec(line);
    if (!match) continue;
    const tags = Object.fromEntries([...match[1]!.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)].map(tag => [tag[1], tag[2]]));
    const count = Number(match[2]);
    if (tags.realm === realm && ['login', 'code_to_token'].includes(tags.event) && tags.error && Number.isFinite(count)) total += count;
  }
  return total;
}

export interface AlertSettings {
  serverErrors: number;
  signInFailures: number;
  /** Private Keycloak metrics address. Unset: sign-in failures are not watched. */
  metricsUrl?: string;
  realm: string;
}

export function alertSettings(env: NodeJS.ProcessEnv, issuer: string): AlertSettings {
  const threshold = (key: string, fallback: number) => {
    const value = env[key] || String(fallback);
    if (!/^[1-9]\d{0,5}$/.test(value)) throw new Error(`${key} must be 1 to 999999`);
    return Number(value);
  };
  return { serverErrors: threshold('ALERT_SERVER_ERRORS', 5), signInFailures: threshold('ALERT_SIGN_IN_FAILURES', 30),
    metricsUrl: env.IAM_METRICS_URL || undefined, realm: issuer.split('/').at(-1) ?? '' };
}

export class AlertStatus {
  private readonly errors: Alarm;
  private readonly failures: Alarm;
  private previous: number | null = null;
  private lastSample: number;

  constructor(private readonly settings: AlertSettings, private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now) {
    this.errors = new Alarm(settings.serverErrors, now);
    this.failures = new Alarm(settings.signInFailures, now);
    this.lastSample = now();
  }

  recordServerError(): void { this.errors.add(); }

  /** Read Keycloak's counters once. They restart at zero with Keycloak. */
  async sample(): Promise<void> {
    if (!this.settings.metricsUrl) return;
    try {
      const response = await this.fetcher(this.settings.metricsUrl, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (!response.ok) { await response.body?.cancel(); return; }
      const text = await response.text();
      if (text.length > maximumMetricsBytes) return;
      const total = failedSignIns(text, this.settings.realm);
      // The first reading is only a baseline: its failures may be days old.
      if (this.previous !== null) this.failures.add(total >= this.previous ? total - this.previous : total);
      this.previous = total;
      this.lastSample = this.now();
    } catch { /* A missed reading shows as "unknown" once it lasts. */ }
  }

  start(): void {
    if (!this.settings.metricsUrl) return;
    void this.sample();
    setInterval(() => void this.sample(), minute).unref();
  }

  status(): { status: AlertState; checks: { serverErrors: AlertState; signInFailures: AlertState | 'off' } } {
    const serverErrors = this.errors.state(), failures = this.failures.state();
    const signInFailures = !this.settings.metricsUrl ? 'off' :
      failures !== 'attention' && this.now() - this.lastSample > 10 * minute ? 'unknown' : failures;
    const status = severity[Math.max(severity.indexOf(serverErrors), signInFailures === 'off' ? 0 : severity.indexOf(signInFailures))]!;
    return { status, checks: { serverErrors, signInFailures } };
  }
}
