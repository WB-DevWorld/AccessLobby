// Independent implementation of the optional server-to-server receipt contract.
const contract = 'accesslobby.peer-session.v0.1';
const maxCheckSeconds = 30;
const maxGraceSeconds = 90;
const retryMilliseconds = 15000;
const responseLimit = 4096;

export class InvalidSessionReceipt extends Error {
  constructor() { super('Invalid session receipt'); }
}

const interval = value => Number.isSafeInteger(value) && value > 0 && value <= maxCheckSeconds;
const expiry = value => Number.isSafeInteger(value) && value > 0;

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Session response unavailable');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > responseLimit) throw new Error('Session response rejected');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Private fields keep the capability out of JSON, inspect output, cookies and UI.
class PeerSession {
  #receipt;
  #expiresAt;
  #checkSeconds;
  #graceSeconds;
  #checkedAt;
  #observedAt;
  #attemptedAt = -Infinity;
  #inFlight = null;
  #ended = false;

  constructor(peer, checkedAt) {
    this.#receipt = peer.receipt;
    this.#expiresAt = peer.expiresAt;
    this.#checkSeconds = peer.checkAfterSeconds;
    this.#graceSeconds = peer.offlineGraceSeconds;
    this.#checkedAt = checkedAt;
    this.#observedAt = checkedAt;
  }

  get expiresAt() { return this.#expiresAt; }

  #available(now) {
    if (this.#ended || now >= this.#expiresAt * 1000) {
      this.#ended = true;
      return 'ended';
    }
    // A clock moving backwards must not create more authentication grace.
    if (now < this.#observedAt) return 'unavailable';
    this.#observedAt = now;
    const age = now - this.#checkedAt;
    return age >= 0 && age < this.#graceSeconds * 1000 ? 'active' : 'unavailable';
  }

  async check({ api, clientId, fetcher, now }) {
    const started = now();
    if (this.#available(started) === 'ended') return 'ended';
    if (started < this.#checkedAt || started < this.#observedAt) return 'unavailable';
    if (started - this.#checkedAt < this.#checkSeconds * 1000) return 'active';
    if (this.#inFlight) {
      await this.#inFlight;
      return this.#available(now());
    }
    if (started - this.#attemptedAt < Math.min(retryMilliseconds, this.#checkSeconds * 1000)) return this.#available(now());
    this.#attemptedAt = started;
    this.#inFlight = (async () => {
      try {
        const response = await fetcher(`${api}/v1/peer-sessions/status`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
          headers: { authorization: `PeerSession ${this.#receipt}`, 'x-accesslobby-client-id': clientId },
        });
        const body = await boundedJson(response);
        if (response.status === 401 && body?.error === 'invalid_peer_session') {
          this.#ended = true;
          return;
        }
        if (response.status !== 200 || body?.contract !== contract || typeof body.active !== 'boolean' ||
            !expiry(body.expiresAt) || body.expiresAt > this.#expiresAt || !interval(body.checkAfterSeconds)) return;
        if (!body.active) { this.#ended = true; return; }
        if (body.expiresAt * 1000 <= now() || now() < started) return;
        this.#expiresAt = body.expiresAt;
        this.#checkSeconds = Math.min(this.#checkSeconds, body.checkAfterSeconds);
        // Time spent awaiting the service consumes grace; it cannot extend it.
        this.#checkedAt = started;
      } catch { /* Outage or invalid reply: preserve only the bounded existing grace. */ }
    })();
    try { await this.#inFlight; }
    finally { this.#inFlight = null; }
    return this.#available(now());
  }
}

/** Only an absent optional property selects the older API/session policy. */
export function negotiatePeerSession(identity, accessExpiresAt, requestedAt = Date.now(), completedAt = Date.now()) {
  if (!Object.hasOwn(identity, 'peerSession')) return undefined;
  const peer = identity.peerSession;
  if (!peer || typeof peer !== 'object' || Array.isArray(peer) || peer.contract !== contract ||
      typeof peer.receipt !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(peer.receipt) ||
      !expiry(peer.expiresAt) || peer.expiresAt * 1000 <= completedAt ||
      !expiry(accessExpiresAt) || peer.expiresAt > accessExpiresAt || peer.expiresAt * 1000 > requestedAt + 3600000 ||
      !interval(peer.checkAfterSeconds) || !Number.isSafeInteger(peer.offlineGraceSeconds) ||
      peer.offlineGraceSeconds < peer.checkAfterSeconds || peer.offlineGraceSeconds > maxGraceSeconds) {
    throw new InvalidSessionReceipt();
  }
  return new PeerSession(peer, requestedAt);
}

/** A status result can affect only the exact local entry captured before I/O. */
export class PeerSessionReconciler {
  constructor(api, clientId, { fetcher = fetch, now = Date.now } = {}) {
    this.options = { api, clientId, fetcher, now };
  }

  async check(store, id, session = store.get(id)) {
    if (!session || store.get(id) !== session) return 'ended';
    let result;
    if (!Number.isFinite(session.expires) || session.expires <= this.options.now()) result = 'ended';
    else if (!Object.hasOwn(session, 'peerSession')) result = 'active';
    else if (!(session.peerSession instanceof PeerSession)) result = 'ended';
    else result = await session.peerSession.check(this.options);
    if (store.get(id) !== session) return 'ended';
    if (session.expires <= this.options.now()) result = 'ended';
    if (result === 'ended') store.delete(id);
    return result;
  }
}
