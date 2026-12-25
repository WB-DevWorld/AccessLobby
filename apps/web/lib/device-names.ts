import { createHash } from 'node:crypto';

/**
 * Names the device behind each recorded session ("Edge on Windows"). The sign-in
 * service already knows it; the website asks with the person's own token, so it
 * sees nobody else's, and AccessLobby stores nothing about devices itself.
 * Addresses and versions in the answer are dropped.
 */
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const word = (value: unknown) => typeof value === 'string' && /^[\p{L}\p{N} ._()-]{1,40}$/u.test(value) && !/^(other|unknown)$/i.test(value.trim()) ? value.trim() : null;

/** By SHA-256 of the sign-in, the form the session list uses. */
export function parseDeviceNames(value: unknown): Map<string, string> {
  const names = new Map<string, string>();
  if (!Array.isArray(value) || value.length > 200) return names;
  for (const device of value) {
    if (!record(device) || !Array.isArray(device.sessions)) continue;
    const system = word(device.os), model = word(device.device);
    for (const session of device.sessions.slice(0, 200)) {
      if (!record(session) || typeof session.id !== 'string' || !session.id) continue;
      const browser = word(typeof session.browser === 'string' ? session.browser.split('/')[0] : null), place = model ?? system;
      const name = browser && place ? `${browser} on ${place}` : browser ?? place;
      if (name) names.set(createHash('sha256').update(session.id).digest('hex'), name);
    }
  }
  return names;
}

/** Empty when the sign-in service does not answer: the page then says the device is not known. */
export async function readDeviceNames(issuer: string, accessToken: string | null, fetcher: typeof fetch = fetch): Promise<Map<string, string>> {
  if (!accessToken) return new Map();
  try {
    const response = await fetcher(`${issuer.replace(/\/+$/, '')}/account/sessions/devices`, { cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, signal: AbortSignal.timeout(3_000) });
    if (response.status !== 200) return new Map();
    const text = await response.text();
    return text.length > 256 * 1024 ? new Map() : parseDeviceNames(JSON.parse(text));
  } catch { return new Map(); }
}
