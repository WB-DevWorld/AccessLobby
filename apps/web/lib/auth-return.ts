/** Invitations retain their exact recipient-bound route. */
export function invitationLoginReturn(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^\/invitations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value);
  return match ? `/invitations/${match[1].toLowerCase()}` : null;
}

/** Account continuation is a finite set of read-only pages, never a command or URL. */
const accountPages = new Map<string, string>([
  ['/account', 'your account'], ['/identity', 'your identity details'],
  ['/contexts', 'your personal and organization choices'], ['/apps', 'your apps'],
  ['/apps/access', 'your app access'], ['/apps/manage', 'developer tools'],
  ['/security', 'your app sessions'], ['/security/history', 'your session history'],
]);
export function accountLoginReturn(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (accountPages.has(value)) return value;
  const detail = /^\/(organizations|apps\/manage)\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/.exec(value);
  return detail && detail[0] === value ? `/${detail[1]}/${detail[2]!.toLowerCase()}` : null;
}

/** Names the task without displaying an identifier or accepting caller-supplied copy. */
export function accountLoginDestination(value: unknown): string {
  const path = accountLoginReturn(value);
  if (path?.startsWith('/organizations/')) return 'the organization page';
  if (path?.startsWith('/apps/manage/')) return 'the application request';
  return accountPages.get(path ?? '') ?? 'your account';
}

export function accountLoginHref(value?: unknown, switchPerson = false): string {
  const returnTo = accountLoginReturn(value), query = new URLSearchParams();
  if (switchPerson) query.set('intent', 'switch');
  if (returnTo) query.set('returnTo', returnTo);
  return `/auth/login${query.size ? '?' + query : ''}`;
}

/** Queryless console pages only: never an action, export, or arbitrary URL. */
export function operatorLoginReturn(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 160) return null;
  if (/^\/admin(?:\/(?:people|operators|organizations|applications|activations|audit))?$/.test(value)) return value;
  const match = /^\/admin\/(people|organizations|applications|activations)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/(sessions|relationships|readiness|launch|suspension))?$/i.exec(value);
  if (!match) return null;
  const [, section, id, child] = match.map(part => part?.toLowerCase());
  if (child && !(section === 'people' && ['sessions', 'relationships'].includes(child)) &&
      !(section === 'applications' && ['readiness', 'launch', 'suspension'].includes(child))) return null;
  return `/admin/${section}/${id}${child ? `/${child}` : ''}`;
}

/** The flow cookie is sealed by login; callback revalidates its local target. */
export function sealedLoginReturn(value: unknown): string | null {
  return invitationLoginReturn(value) ?? accountLoginReturn(value) ?? operatorLoginReturn(value);
}

export function operatorVerificationHref(value: unknown): string {
  return `/auth/login?${new URLSearchParams({ intent: 'operator', returnTo: operatorLoginReturn(value) ?? '/admin' })}`;
}
