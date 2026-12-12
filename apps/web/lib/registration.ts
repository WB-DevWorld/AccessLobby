import { isPublicRegistrationEnabled } from './features';

const cacheMilliseconds = 2_000, timeoutMilliseconds = 1_500;
let cached: { until: number; admitted: boolean } | undefined;
let pending: Promise<boolean> | undefined;

async function operatorAdmits(): Promise<boolean> {
  if (cached && cached.until > Date.now()) return cached.admitted;
  pending ??= (async () => {
    let admitted = false;
    try {
      admitted = (await fetch(`${process.env.API_INTERNAL_URL}/v1/public/registration`, {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMilliseconds),
      })).status === 204;
    } catch { /* Not offered while the setting cannot be read. */ }
    cached = { until: Date.now() + cacheMilliseconds, admitted };
    return admitted;
  })().finally(() => { pending = undefined; });
  return pending;
}

/** The deployment must allow sign-up and an operator must not have closed it
 * (ADR 031). This decides what is offered; the sign-in gateway enforces it. */
export async function isRegistrationOpen(): Promise<boolean> {
  return isPublicRegistrationEnabled() && await operatorAdmits();
}
