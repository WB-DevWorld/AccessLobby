import { adminUuid } from './admin-model';
import { auditPageHref, parseAuditFilters } from './audit-tools';

export const auditActionLabels: Readonly<Record<string, string>> = {
  'person.suspended': 'Person suspended',
  'person.reenabled': 'Person re-enabled',
  'person.app_session_ended': 'Participating app session ended',
  'person.authentication_invalidated': 'Person authentication invalidated',
  'application.review_approved': 'Application review approved',
  'application.review_rejected': 'Application review rejected',
  'application.activated': 'Application activated',
  'application.suspended': 'Application suspended',
  'application.launch_set': 'Application launch link saved',
  'application.launch_removed': 'Application launch link removed',
  'application.activation_job.queued': 'Activation queued',
  'application.activation_job.retried': 'Activation retry queued',
  'application.activation_job.succeeded': 'Activation completed',
  'application.activation_job.failed': 'Activation failed',
  'application.activation_job.exhausted': 'Activation attempts exhausted',
  'operator.staff_import.enabled': 'Staff import turned on',
  'operator.staff_import.disabled': 'Staff import turned off',
  'operator.registration.opened': 'Sign-up opening saved',
  'operator.registration.closed': 'Sign-up closing saved',
  'operator.directory.opened': 'Directory opened to everyone',
  'operator.directory.closed': 'Directory closed to visitors',
  'operator.organization.suspended': 'Organization suspended',
  'operator.organization.reinstated': 'Organization suspension lifted',
  'operator.organization_listing.blocked': 'Organization listing taken down',
  'operator.organization_listing.allowed': 'Organization listing allowed again',
  'operator.ai.enabled': 'AI turned on',
  'operator.ai.disabled': 'AI turned off',
  'operator.ai.limit_changed': 'AI monthly limit changed',
  'application.description_retried': 'AI description queued again',
  'operator.registration.applied': 'Sign-up setting applied to sign-in',
  ...Object.fromEntries([
    ['support_reader', 'Console reader'], ['application_reviewer', 'Application reviewer'],
    ['identity_operator', 'Identity operator'], ['application_operator', 'Application operator'],
    ['platform_admin', 'Platform administrator'], ['platform_owner', 'Platform owner'],
  ].flatMap(([role, label]) => [
    [`operator.role.${role}.granted`, `${label} access granted`],
    [`operator.role.${role}.revoked`, `${label} access revoked`],
  ])),
};

const targetPaths: Readonly<Record<string, string>> = {
  person: '/admin/people', application: '/admin/applications',
  activation_job: '/admin/activations', organization: '/admin/organizations',
};
export const auditTargetLabels: Readonly<Record<string, string>> = {
  person: 'Person', application: 'Application', activation_job: 'Activation job', organization: 'Organization',
  platform_setting: 'Platform setting',
};

export function auditActionLabel(action: string): string {
  return Object.hasOwn(auditActionLabels, action) ? auditActionLabels[action]! : action;
}
export function auditActionHistoryHref(action: string): string | null {
  const filters = parseAuditFilters({ action });
  return filters ? auditPageHref(filters) : null;
}
export function operatorRecordHref(type: string, id: string): string | null {
  return Object.hasOwn(targetPaths, type) && adminUuid(id) ? `${targetPaths[type]}/${id.toLowerCase()}` : null;
}
export function operatorTargetHistoryHref(type: string, id: string): string | null {
  return operatorRecordHref(type, id) ? auditPageHref({ targetType: type, targetId: id.toLowerCase() }) : null;
}
export function operatorActorHistoryHref(id: string): string | null {
  return adminUuid(id) ? auditPageHref({ actorPersonId: id.toLowerCase() }) : null;
}
