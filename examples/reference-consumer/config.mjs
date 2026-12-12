export function publicRegistrationEnabled(value = process.env.PUBLIC_REGISTRATION_ENABLED) {
  return String(value || '').trim().toLowerCase() === 'true';
}
export function appEntryRequired(value = process.env.APP_ENTRY_REQUIRED) {
  return String(value || '').trim().toLowerCase() === 'true';
}
export function notesEnabled(value = process.env.NOTES_ENABLED) {
  return String(value || '').trim().toLowerCase() === 'true';
}

const allowedScheme = url => url.protocol === 'https:' ||
  (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));

/** Normalise CONSUMER_ORIGIN to its exact origin (a trailing `/` is removed). The
 * callback URI is built from it and must match the registered redirect exactly. */
export function consumerOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('CONSUMER_ORIGIN must be an origin'); }
  if (!allowedScheme(url)) throw new Error('HTTPS required outside localhost');
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password || /[?#]/.test(value)) {
    throw new Error('CONSUMER_ORIGIN must be an origin');
  }
  return url.origin;
}

/** Optional link to the person's AccessLobby apps page, shown on access refusals. */
export function optionalLink(value, name) {
  if (!value || !String(value).trim()) return undefined;
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new Error(`${name} must be an absolute URL`); }
  if (!allowedScheme(url) || url.username || url.password || url.hash) throw new Error(`${name} must be an HTTPS URL without credentials`);
  return url.href;
}

/** Seconds to reuse issuer discovery metadata; 0 disables reuse. */
export function discoveryCacheSeconds(value = process.env.OIDC_DISCOVERY_CACHE_SECONDS) {
  if (value === undefined || value === '') return 300;
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error('OIDC_DISCOVERY_CACHE_SECONDS must be an integer from 0 to 3600');
  return seconds;
}
