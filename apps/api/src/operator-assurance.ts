import type { AuthenticatedSubject } from './auth.js';
import { OperatorError, validOperatorRole } from './operators.js';

/** Roles must come from the caller's current database operator check, never
 * token realm roles, form input or a browser cookie. This gate adds assurance;
 * existing person/cutoff/SID and per-action permissions remain required. */
export function assertOperatorAssurance(actor: AuthenticatedSubject, currentRoles: readonly unknown[], required: boolean): void {
  if (!actor || actor.client !== 'accesslobby-web' || !Array.isArray(currentRoles) || !currentRoles.some(validOperatorRole)) {
    throw new OperatorError(403, 'operator_access_denied');
  }
  if (typeof required !== 'boolean') throw new OperatorError(503, 'operator_policy_unavailable');
  if (required && actor.acr !== '2') throw new OperatorError(403, 'operator_step_up_required');
}

/** Only configured policy is advertised, without person, role or token data. */
export function operatorAssuranceCapability(required: boolean) {
  if (typeof required !== 'boolean') throw new OperatorError(503, 'operator_policy_unavailable');
  return { operatorMfaRequired: required, operatorMfaAcr: '2' as const };
}
