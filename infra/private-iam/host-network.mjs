// Chromium on Linux watches the host's network addresses. When Docker adds a
// bridge or veth pair, the kernel finishes IPv6 duplicate-address detection a
// moment later and Chromium aborts every request in flight with
// net::ERR_NETWORK_CHANGED. The Keycloak console does not retry a request that
// was aborted that way, so it never sends itself to the sign-in page.
// These helpers let the smoke wait until the host's addresses stop changing
// before the browser starts, and recognize that one browser failure.
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';

// IFA_F_TENTATIVE: IPv6 duplicate-address detection is still running.
const IFA_F_TENTATIVE = 0x40;

/** Reads the host's interface addresses as one comparable value. The value
 * is only compared between reads and is never written to evidence. */
export async function readHostNetwork({ interfaces = networkInterfaces, readInet6 = defaultReadInet6 } = {}) {
  const addresses = [];
  for (const [name, entries] of Object.entries(interfaces() || {})) {
    for (const entry of entries || []) addresses.push(`${name}|${entry.family}|${entry.address}`);
  }
  let tentative = 0;
  const inet6 = await readInet6();
  for (const line of inet6.split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 6) continue;
    const flags = Number.parseInt(fields[4], 16);
    if (Number.isFinite(flags) && (flags & IFA_F_TENTATIVE)) tentative++;
    addresses.push(`${fields[5]}|inet6flags|${fields[0]}|${fields[4]}`);
  }
  addresses.sort();
  return { fingerprint: addresses.join('\n'), tentative };
}

async function defaultReadInet6() {
  try { return await readFile('/proc/net/if_inet6', 'utf8'); } catch { return ''; }
}

/** Waits for `stableSamples` reads in a row that show the same address set
 * and no tentative IPv6 address. Returns fixed evidence only. It never
 * throws: if the host does not settle in time, the smoke still runs and the
 * browser retry below is the second line of defence. */
export async function waitForStableHostNetwork({ read = readHostNetwork, intervalMs = 500, stableSamples = 4,
  timeoutMs = 30000, sleep = ms => new Promise(done => setTimeout(done, ms)), now = Date.now } = {}) {
  const started = now();
  let previous = null;
  let unchanged = 0;
  let changes = 0;
  let samples = 0;
  for (;;) {
    const current = await read();
    samples++;
    if (previous !== null && current.fingerprint !== previous) changes++;
    const clean = current.tentative === 0;
    unchanged = !clean ? 0 : current.fingerprint === previous ? unchanged + 1 : 1;
    previous = current.fingerprint;
    if (unchanged >= stableSamples) return { stable: true, waitedMs: now() - started, samples, changes };
    if (now() - started >= timeoutMs) return { stable: false, waitedMs: now() - started, samples, changes };
    await sleep(intervalMs);
  }
}

/** True only when the browser reported net::ERR_NETWORK_CHANGED. */
export function isNetworkChangeFailure(evidence) {
  return Array.isArray(evidence?.networkCodes) && evidence.networkCodes.includes('ERR_NETWORK_CHANGED');
}
