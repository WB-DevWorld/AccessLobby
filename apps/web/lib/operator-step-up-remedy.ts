import { operatorLoginReturn } from './auth-return';
import { operatorStepUpError } from './operator-step-up';

export type OperatorDeniedState = { state: 'signed-out' | 'forbidden' | 'unavailable'; reason?: 'operator-step-up-required' };

export function needsOperatorVerification(value: { state: string; reason?: unknown }): boolean {
  return value.state === 'forbidden' && value.reason === 'operator-step-up-required';
}

export function operatorStepUpDenied(status: number, value: unknown): boolean {
  return status === 403 && typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.hasOwn(value, 'error') && (value as { error?: unknown }).error === operatorStepUpError;
}

/** A stale action returns to a GET page that offers deliberate verification.
 * Never start login automatically, carry its form data, or replay a mutation.
 * Relative Location also avoids reflecting any caller-supplied origin. */
export function operatorStepUpRedirect(target: unknown): Response {
  return new Response(null, { status: 303, headers: { location: operatorLoginReturn(target) ?? '/admin',
    'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' } });
}
