/** VER-001: the result of an identity check by ZeroTrust Verify, for the person it is about. */
export const accountVerificationContract = 'accesslobby.account-verification.v0.1';
export const accountVerificationPath = '/v1/account/verification';
const outcomes = ['pending', 'verified', 'rejected'] as const;

export type IdentityCheck = { outcome: typeof outcomes[number]; decidedAt: string };
/** `none` hides the row: most people never ask for a check. `unavailable` must not look like `none`. */
export type AccountVerification = { state: 'none' } | { state: 'unavailable' } | { state: 'result'; check: IdentityCheck };

export function parseAccountVerification(value: unknown): AccountVerification {
  const body = value as { contract?: unknown; identity?: { outcome?: unknown; decidedAt?: unknown } | null } | null;
  if (!body || typeof body !== 'object' || body.contract !== accountVerificationContract) return { state: 'unavailable' };
  if (body.identity === null) return { state: 'none' };
  const { outcome, decidedAt } = body.identity ?? {};
  if (!outcomes.includes(outcome as never) || typeof decidedAt !== 'string' || decidedAt.length > 40 || !Number.isFinite(Date.parse(decidedAt))) return { state: 'unavailable' };
  return { state: 'result', check: { outcome: outcome as IdentityCheck['outcome'], decidedAt } };
}

/** Only `verified` may say "confirmed". */
export const identityCheckText: Record<IdentityCheck['outcome'], string> = {
  pending: 'ZeroTrust Verify is checking your identity. Started',
  verified: 'ZeroTrust Verify confirmed your identity on',
  rejected: 'ZeroTrust Verify could not confirm your identity. Decided on',
};
