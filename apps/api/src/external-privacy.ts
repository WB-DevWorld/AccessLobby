/** Privacy gate on ALREADY cryptographically validated claims; this never verifies or issues a JWT. */
export interface ExternalExposure {
  clientId: string; subject: string; apiAudience?: string;
  /** Apps of one confirmed company name the same group and share one `sub` (PID-001).
   * Without it, the app stands alone. Session identifiers are never shared. */
  companyGroup?: string;
  /** Claims the person allowed this app to receive from userinfo, such as `email`. */
  allowedClaims?: string[];
  idToken: Record<string, unknown>; /** Null when the token is random text with nothing to read (EXT-001). */
  accessToken: Record<string, unknown> | null; userInfo: Record<string, unknown>;
}
interface Finding { client: number; surface: 'idToken' | 'accessToken' | 'userInfo' | 'profile'; code: string; claim?: string }
const permitted = {
  idToken: new Set(['iss', 'sub', 'aud', 'azp', 'exp', 'iat', 'auth_time', 'nonce', 'at_hash', 'c_hash', 'acr', 'amr', 'sid', 'jti', 'accesslobby_previous_sub']),
  accessToken: new Set(['iss', 'sub', 'aud', 'azp', 'exp', 'iat', 'auth_time', 'scope', 'typ', 'sid', 'jti', 'acr', 'amr']),
  userInfo: new Set(['sub', 'accesslobby_previous_sub'])
};
const values = (value: unknown): string[] => typeof value === 'string' ? [value] :
  Array.isArray(value) ? value.flatMap(values) : value && typeof value === 'object' ? Object.values(value).flatMap(values) : [];
const audience = (value: unknown) => typeof value === 'string' ? [value] : Array.isArray(value) && value.every(v => typeof v === 'string') ? value : [];

// A named group can never collide with a lone app's own identifier.
const group = (exposure: ExternalExposure) => JSON.stringify(exposure.companyGroup === undefined
  ? ['app', exposure.clientId] : ['company', exposure.companyGroup]);

export function auditExternalPrivacy(exposures: ExternalExposure[], forbiddenInternalIdentifiers: string[]) {
  const findings: Finding[] = [];
  exposures.forEach((exposure, index) => {
    const add = (surface: Finding['surface'], code: string, claim?: string) => findings.push({ client: index, surface, code, ...(claim ? { claim } : {}) });
    if (!/^alx_[A-Za-z0-9_-]{43}$/.test(exposure.subject)) add('profile', 'invalid_app_scoped_subject');
    if (exposure.accessToken && (!exposure.apiAudience || exposure.apiAudience === 'accesslobby-api')) add('profile', 'first_party_api_audience_forbidden');
    for (const surface of ['idToken', 'accessToken', 'userInfo'] as const) {
      const claims = exposure[surface];
      if (!claims) continue;
      if (claims.sub !== exposure.subject) add(surface, 'subject_contract_mismatch', 'sub');
      for (const key of Object.keys(claims)) {
        if (!permitted[surface].has(key) && !(surface === 'userInfo' && exposure.allowedClaims?.includes(key))) add(surface, 'undeclared_claim', key);
      }
      for (const value of values(claims)) {
        if (forbiddenInternalIdentifiers.some(internal => internal.length >= 8 && value.includes(internal))) {
          add(surface, 'internal_identifier_exposed'); break;
        }
      }
      // Compare every emitted sub/sid/session identifier across every token surface.
      for (const key of ['sub', 'sid', 'session_state']) {
        const value = claims[key];
        if (typeof value === 'string' && exposures.some((other, otherIndex) => otherIndex !== index &&
          other.clientId !== exposure.clientId && !(key === 'sub' && group(other) === group(exposure)) && ['idToken', 'accessToken', 'userInfo'].some(name =>
            (other[name as 'idToken' | 'accessToken' | 'userInfo'])?.[key] === value))) add(surface, 'cross_client_identifier', key);
      }
    }
    if (exposures.some(other => group(other) === group(exposure) && other.subject !== exposure.subject)) add('profile', 'company_subject_mismatch');
    const idAudience = audience(exposure.idToken.aud);
    if (idAudience.length !== 1 || idAudience[0] !== exposure.clientId) add('idToken', 'unexpected_audience', 'aud');
    if (!exposure.accessToken) return;
    const apiAudience = audience(exposure.accessToken.aud);
    if (apiAudience.length !== 1 || apiAudience[0] !== exposure.apiAudience || apiAudience.includes('accesslobby-api')) add('accessToken', 'unexpected_audience', 'aud');
    if (exposure.accessToken.scope !== 'openid') add('accessToken', 'undeclared_scopes', 'scope');
  });
  if (new Set(exposures.map(group)).size < 2) findings.push({ client: -1, surface: 'profile', code: 'independent_clients_required' });
  // Reports contain finding categories/claim names only, never identifiers, tokens or profile values.
  return { contract: 'accesslobby.external-privacy-audit.v0.2', passed: findings.length === 0, clients: exposures.length, findings };
}
