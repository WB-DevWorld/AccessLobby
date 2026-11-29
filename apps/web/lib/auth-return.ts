/** Ordinary login returns remain limited to an exact invitation UUID. */
export function invitationLoginReturn(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^\/invitations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value);
  return match ? `/invitations/${match[1].toLowerCase()}` : null;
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
  return invitationLoginReturn(value) ?? operatorLoginReturn(value);
}

export function operatorVerificationHref(value: unknown): string {
  return `/auth/login?${new URLSearchParams({ intent: 'operator', returnTo: operatorLoginReturn(value) ?? '/admin' })}`;
}
