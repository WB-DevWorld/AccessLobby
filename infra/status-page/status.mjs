/** Reads the monitoring stack's own checks and turns them into the states on the page.
 * Prometheus is asked on a timer, never because someone opened the page. */
const CHECK_MS = 30_000;            // The stack checks each address this often.
const FRESH_MS = 100_000;           // Three missed checks: we no longer know.
const DOWN_AFTER_MS = 120_000;      // The same two minutes after which the stack sends an alert.
const JOIN_MS = 100_000;            // Failures closer together than this are one interruption.
export const HISTORY_DAYS = 7;
const HISTORY_MS = HISTORY_DAYS * 86_400_000;
const CHUNK_MS = 3.5 * 86_400_000;  // Prometheus answers at most 11,000 points per series.

const PROBES = 'probe_success{job="blackbox-http"}';
const ERRORS = 'probe_failed_due_to_regex{job="alarm-server-errors"}';

export function prometheus(base, fetcher = fetch) {
  const ask = async (path, parameters) => {
    const reply = await fetcher(`${base}/api/v1/${path}?${new URLSearchParams(parameters)}`, { signal: AbortSignal.timeout(10_000) });
    const body = await reply.json();
    if (!reply.ok || body.status !== 'success') throw new Error(`Prometheus answered ${reply.status}`);
    return body.data.result;
  };
  return {
    instant: (query, at) => ask('query', { query, time: at / 1000 }),
    range: (query, start, end) => ask('query_range', { query, start: start / 1000, end: end / 1000, step: CHECK_MS / 1000 }),
  };
}

const host = value => { try { return new URL(value).host; } catch { return null; } };
const points = series => series.values.map(([at, value]) => ({ at: Math.round(at * 1000), ok: Number(value) === 1 }));

/** Keeps only the series of our own services: the same Prometheus also watches other products. */
function byService(services, result, read) {
  const found = new Map();
  for (const service of services) {
    const mine = result.filter(series => host(series.metric.instance) === host(service.address));
    if (mine.length) found.set(service.id, mine.flatMap(read).sort((a, b) => a.at - b.at));
  }
  return found;
}

export async function readChecks(client, services, now) {
  const [probes, errors] = await Promise.all([client.instant(`${PROBES}[5m]`, now), client.instant(`${ERRORS}[5m]`, now)]);
  return { at: now, probes: byService(services, probes, points), errors: byService(services, errors, points) };
}

export async function readHistory(client, services, now) {
  const start = now - HISTORY_MS;
  const live = services.filter(service => service.environment === 'live');
  // The short window keeps a failure from being repeated through a gap in the monitoring itself.
  const failing = `last_over_time(${PROBES}[45s]) == 0`;
  const [first, second, oldest, counted] = await Promise.all([
    client.range(failing, start, start + CHUNK_MS),
    client.range(failing, start + CHUNK_MS + CHECK_MS, now),
    client.instant(`min_over_time(timestamp(${PROBES})[${HISTORY_DAYS}d:10m])`, now),
    client.instant(`count_over_time(${PROBES}[${HISTORY_DAYS}d])`, now),
  ]);
  const single = series => [{ at: 0, value: Number(series.value[1]) }];
  const failures = byService(live, [...first, ...second], points);
  const starts = byService(live, oldest, single), counts = byService(live, counted, single);
  const from = Math.max(start, ...live.map(service => (starts.get(service.id)?.[0].value ?? now / 1000) * 1000));
  const missed = live.map(service => {
    const began = Math.max(start, (starts.get(service.id)?.[0].value ?? now / 1000) * 1000);
    return Math.max(0, now - began - (counts.get(service.id)?.[0].value ?? 0) * CHECK_MS);
  });
  return { at: now, from, complete: live.every(service => starts.has(service.id)), missedMs: Math.max(0, ...missed), interruptions: group(live, failures) };
}

/** Two or more failed checks in a row, joined across the services that failed together. */
export function group(services, failures) {
  const runs = [];
  for (const service of services) {
    let run;
    for (const { at } of failures.get(service.id) ?? []) {
      if (run && at - run.last <= JOIN_MS) { run.last = at; run.checks += 1; }
      else runs.push(run = { service: service.id, start: at, last: at, checks: 1 });
    }
  }
  const events = [];
  for (const run of runs.filter(entry => entry.checks > 1).sort((a, b) => a.start - b.start)) {
    const event = events.at(-1), end = run.last + CHECK_MS;
    if (event && run.start <= event.end + CHECK_MS) { event.end = Math.max(event.end, end); event.services.add(run.service); }
    else events.push({ start: run.start, end, services: new Set([run.service]) });
  }
  return events.map(event => ({ ...event, services: services.filter(service => event.services.has(service.id)).map(service => service.id) })).reverse();
}

function stateOf(id, checks, now) {
  const probes = checks?.probes.get(id) ?? [], last = probes.at(-1);
  if (!last || now - last.at > FRESH_MS) return { state: 'unknown' };
  if (!last.ok) {
    const before = probes.findLastIndex(point => point.ok), since = probes[before + 1].at;
    return { state: now - since >= DOWN_AFTER_MS ? 'not_working' : 'checking', since, longer: before < 0 };
  }
  const error = checks.errors.get(id)?.at(-1); // Here 1 means that the app reports too many errors.
  return { state: error?.ok && now - error.at <= 2 * FRESH_MS ? 'errors' : 'working' };
}

/** `checks` and `history` may be old or missing: then the answer is "unknown", never "working". */
export function view(services, checks, history, now) {
  const list = services.map(service => {
    const result = { id: service.id, environment: service.environment, name: service.name, about: service.about, ...stateOf(service.id, checks, now) };
    if (result.since) {
      const earlier = history?.interruptions.find(event => event.services.includes(service.id) && event.end + JOIN_MS >= result.since);
      if (earlier) result.since = Math.min(result.since, earlier.start);
      else if (result.longer) delete result.since; // It began before these checks and the record cannot say when.
    }
    delete result.longer;
    return result;
  });
  const states = list.filter(service => service.environment === 'live').map(service => service.state);
  const overall = ['not_working', 'checking', 'unknown', 'errors'].find(state => states.includes(state)) ?? 'working';
  return { checkedAt: checks?.at ?? null, overall, services: list, history: history && now - history.at < 3_600_000 ? history : null };
}
