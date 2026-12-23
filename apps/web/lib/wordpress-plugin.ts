import { developerEnvironments } from './developer-docs';

/** What the plugin's "Open the request form" button sends (integrations/wordpress/src/Admin.php). */
export type ConnectionPrefill = { name: string; clientId: string; callback: string; logout: string; backchannel: string };
const keys = ['platform', 'name', 'client', 'callback', 'logout', 'backchannel'] as const;
type Query = Record<string, string | string[] | undefined>;

/** The page's own parameters, without the prefill ones, so its strict filters stay strict. */
export const withoutPrefill = (query: Query): Query =>
  Object.fromEntries(Object.entries(query).filter(([key]) => !(keys as readonly string[]).includes(key)));

function address(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash ? url : null;
  } catch { return null; }
}

/** Fills the form only; the person still reads and sends it. Null unless every address is HTTPS on one site. */
export function wordpressPrefill(query: Query): ConnectionPrefill | null {
  if (query.platform !== 'wordpress') return null;
  const [callback, logout, backchannel] = [address(query.callback), address(query.logout), address(query.backchannel)];
  if (!callback || !logout || !backchannel || logout.origin !== callback.origin || backchannel.origin !== callback.origin ||
      callback.searchParams.get('action') !== 'al_callback' || logout.searchParams.get('action') !== 'al_signed_out') return null;
  const name = typeof query.name === 'string' && !/[\x00-\x1f\x7f]/.test(query.name) ? query.name.trim().slice(0, 120) : '';
  const clientId = typeof query.client === 'string' && /^[a-z][a-z0-9_-]{2,79}$/.test(query.client) ? query.client : '';
  return { name, clientId, callback: query.callback as string, logout: query.logout as string, backchannel: query.backchannel as string };
}

/** The choice to make under "AccessLobby service" in the plugin, for this website's own sign-in service. */
export function pluginService(issuer: string | undefined): string | null {
  const environment = developerEnvironments.find(item => item.issuer === issuer);
  return !environment ? null : environment.name === 'Staging' ? 'AccessLobby staging (testing only)' : 'AccessLobby';
}
