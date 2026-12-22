/** Unhandled server errors in this web process over the last half hour
 * (ADR 036). Next bundles instrumentation and routes separately, so the count
 * lives on globalThis. An alarm that has ended stays "recent" for twelve
 * hours, because the check that reads it can run hours late. */
const windowMs = 30 * 60_000, rememberedMs = 12 * 60 * 60_000;
const threshold = 5;
const store = globalThis as typeof globalThis & { accessLobbyServerErrors?: { newest: number[]; lastRaised: number } };
const errors = () => store.accessLobbyServerErrors ??= { newest: [], lastRaised: -Infinity };
const raised = (now: number) => errors().newest.filter(at => now - at < windowMs).length >= threshold;

export function recordServerError(now = Date.now()): void {
  // Only the newest few matter for the threshold, so memory stays bounded.
  errors().newest = [...errors().newest, now].slice(-threshold);
  if (raised(now)) errors().lastRaised = now;
}

export function serverErrorState(now = Date.now()): 'ok' | 'recent' | 'attention' {
  return raised(now) ? 'attention' : now - errors().lastRaised < rememberedMs ? 'recent' : 'ok';
}
