/**
 * Search engines may index AccessLobby's public pages only where an operator
 * opts in with WEB_SEARCH_INDEXING=allow (production). Staging, previews and
 * any unset deployment stay out of search results.
 */
export const publicIndexablePaths = ['/', '/products', '/directory', '/help', '/privacy', '/trust', '/developers', '/developers/connect', '/developers/kits', '/developers/kits/php', '/developers/kits/python', '/developers/services', '/developers/moving', '/developers/outages', '/developers/wordpress', '/developers/api'] as const;

export function searchIndexingAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.WEB_SEARCH_INDEXING === 'allow';
}

export function publicBaseUrl(env: Record<string, string | undefined> = process.env): URL | undefined {
  try { return env.WEB_BASE_URL ? new URL(env.WEB_BASE_URL) : undefined; } catch { return undefined; }
}
