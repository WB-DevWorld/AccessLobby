import { databaseUrl } from './database-url.js';

export interface Config {
  databaseUrl: string;
  issuer: string;
  audience: string;
  allowedClients: string[];
  port: number;
  version: string;
  operatorMfaRequired: boolean;
  /** PUBLIC_REGISTRATION_ENABLED, the deployment's upper limit on new accounts
   * (ADR 031). The same value sets the realm's registrationAllowed. Unset means
   * closed, as in every compose file. */
  publicRegistrationEnabled: boolean;
  /** How long startup keeps waiting for the sign-in service, in seconds. */
  discoveryWaitSeconds?: number;
}

export function config(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (key: string) => {
    const value = env[key];
    if (!value) throw new Error(`Missing ${key}`);
    return value;
  };
  const issuer = required('OIDC_ISSUER');
  const url = new URL(issuer);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error('OIDC_ISSUER must use HTTPS');
  }
  if (issuer.endsWith('/')) throw new Error('OIDC_ISSUER must not end with /');
  const allowedClients = required('ALLOWED_CLIENT_IDS').split(',').map(s => s.trim()).filter(Boolean);
  if (allowedClients.length === 0) throw new Error('No allowed clients');
  const mfa = env.OPERATOR_MFA_REQUIRED;
  if (mfa !== undefined && mfa !== 'true' && mfa !== 'false') throw new Error('OPERATOR_MFA_REQUIRED must be true or false');
  const registration = env.PUBLIC_REGISTRATION_ENABLED;
  if (registration !== undefined && registration !== 'true' && registration !== 'false') {
    throw new Error('PUBLIC_REGISTRATION_ENABLED must be true or false');
  }
  const wait = env.OIDC_DISCOVERY_WAIT_SECONDS ?? '180';
  if (!/^\d{1,4}$/.test(wait) || Number(wait) > 900) throw new Error('OIDC_DISCOVERY_WAIT_SECONDS must be 0 to 900');
  const database = databaseUrl(env);
  if (!database) throw new Error('Missing DATABASE_URL');
  return {
    databaseUrl: database, issuer,
    audience: required('OIDC_API_AUDIENCE'), allowedClients,
    port: Number(env.PORT ?? 3001), version: env.GIT_SHA ?? 'local', operatorMfaRequired: mfa === 'true',
    publicRegistrationEnabled: registration === 'true',
    discoveryWaitSeconds: Number(wait)
  };
}
