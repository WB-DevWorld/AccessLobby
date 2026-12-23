/**
 * ROL-001. The one SQL condition for "this person holds this operator role
 * now": not revoked, and not past its end date. Every read of
 * platform_operator_roles that decides or shows current authority uses it;
 * operator-role-status.test.ts fails on a query that checks only revoked_at.
 * clock_timestamp(), not now(): a transaction that waited for a lock must not
 * act on a role that ended meanwhile.
 */
export const currentOperatorRole = (alias = ''): string => {
  const column = alias ? `${alias}.` : '';
  return `(${column}revoked_at IS NULL AND (${column}expires_at IS NULL OR ${column}expires_at>clock_timestamp()))`;
};
