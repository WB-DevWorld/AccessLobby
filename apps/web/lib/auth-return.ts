/** Invitations retain their exact recipient-bound route. */
export function invitationLoginReturn(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^\/invitations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value);
  return match ? `/invitations/${match[1].toLowerCase()}` : null;
}

/** Account continuation is a finite set of read-only pages, never a command or URL. */
const accountPages = new Map<string, string>([
  ['/account', 'your account'], ['/identity', 'your identity details'], ['/identity/responsibilities', 'your responsibilities'], ['/identity/terms', 'the terms of service'],
  ['/contexts', 'your personal and organization choices'], ['/apps', 'your apps'], ['/directory', 'the directory'],
  ['/apps/access', 'your app access'], ['/apps/connected', 'your connected apps'], ['/apps/manage', 'developer tools'],
  ['/apps/manage/agents', 'your services and AI agents'],
  ['/apps/agents', 'the AI agents acting for you'], ['/apps/record', 'what you agreed to share'],
  ['/apps/manage/groups', 'your app groups'], ['/apps/manage/tests', 'your test apps'],
  ['/apps/manage/requests', 'the requests for your apps'],
  ['/apps/sharing', 'what you share'],
  ['/verify-email', 'email verification'], ['/two-step', 'two-step sign-in'], ['/switch', 'your apps'],
  ['/security', 'your sign-in methods and app sessions'], ['/security/history', 'your session history'],
  ['/security/recovery-key', 'your recovery key'], ['/accounts/merge', 'joining your two accounts'],
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function accountPage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (accountPages.has(value)) return value;
  // ACC-001: the account list, also as opened by a connected app.
  if (value === '/accounts' || /^\/accounts\?client_id=[a-z0-9_-]{1,80}$/.test(value) && !value.endsWith('\n')) return value;
  const open = /^\/apps\/open\/[a-z0-9_-]{1,80}$/.exec(value);
  if (open) return open[0] === value ? value : null;
  const agent = /^\/apps\/(?:manage\/)?agents\/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$/.exec(value);
  if (agent && agent[0] === value) return value.toLowerCase();
  const permission = /^\/apps\/sharing\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/[a-z][a-z0-9_]{1,39}(?:\?continue=[A-Za-z0-9_-]{10,64})?$/.exec(value);
  if (permission) return permission[0] === value ? value : null;
  const company = /^\/organizations\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/(?:outside-apps(?:\/stopped)?|work-apps|new-owner)$/.exec(value);
  if (company) return company[0] === value ? value : null;
  const listing = /^\/organizations\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/listing$/i.exec(value);
  if (listing) return listing[0] === value ? value.toLowerCase() : null;
  // The chosen people are not carried through sign-in, so return to the organization to choose again.
  const change = /^(\/organizations\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/members\/change$/i.exec(value);
  if (change) return change[1]!.toLowerCase();
  const unit = /^\/organizations\/([0-9a-f-]{36})\/structure(?:\/([0-9a-f-]{36}))?$/i.exec(value);
  if (unit && unit.slice(1).every(id => id === undefined || uuid.test(id))) return value.toLowerCase();
  // ORG-005: with the organization type the app suggested. The page ignores a type it does not know.
  const choice = /^\/apps\/connected\/[a-z0-9_-]{1,80}\/organization(?:\?type=[a-z_]{1,40})?$/.exec(value);
  if (choice) return choice[0] === value ? value : null;
  const enter = /^\/apps\/enter\/[a-z0-9_-]{1,80}$/.exec(value);
  if (enter) return enter[0] === value ? value : null;
  const apps = /^\/organizations\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\/apps(?:\/(people|report|([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(\/reviews|\/rules)?))?$/.exec(value);
  if (apps) return `/organizations/${apps[1]!.toLowerCase()}/apps${apps[2] ? '/' + apps[2].toLowerCase() : ''}`;
  const detail = /^\/(organizations|apps\/manage)\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(\/(?:grants|insights|market|agents|change|connection|keys|notices|support|listing|companies|staff-import|leavers|billing))?$/.exec(value);
  if (!detail || detail[0] !== value || (detail[3] && detail[1] !== (['/staff-import', '/leavers', '/billing'].includes(detail[3]) ? 'organizations' : 'apps/manage'))) return null;
  return `/${detail[1]}/${detail[2]!.toLowerCase()}${detail[3] ?? ''}`;
}

/** ACC-001: the account list with the page to go back to, which must itself be a known page and never the list. */
function accountListReturn(value: unknown): string | null {
  const query = typeof value === 'string' ? /^\/accounts\?(returnTo=.{1,380})$/.exec(value)?.[1] : undefined;
  const page = new URLSearchParams(query).get('returnTo');
  const known = invitationLoginReturn(page) ?? accountPage(page) ?? operatorLoginReturn(page);
  const link = `/accounts?${new URLSearchParams({ returnTo: known ?? '' })}`;
  return known && known !== '/accounts' && !known.startsWith('/accounts?') && link === value ? link : null;
}
/** OWN-003: confirming with a second step returns to a request for a new owner and nowhere else. */
export function ownerRequestReturn(value: unknown): string | null {
  const path = accountPage(value);
  return path?.endsWith('/new-owner') ? path : null;
}
export function accountLoginReturn(value: unknown): string | null {
  return accountPage(value) ?? accountListReturn(value);
}

/** Names the task without displaying an identifier or accepting caller-supplied copy. */
export function accountLoginDestination(value: unknown): string {
  const path = accountLoginReturn(value);
  if (path?.endsWith('/outside-apps/stopped')) return 'the people who stopped sharing';
  if (path?.endsWith('/new-owner')) return 'the request for a new owner';
  if (path?.endsWith('/work-apps')) return 'the outside apps your organization uses';
  if (path?.endsWith('/outside-apps')) return 'your company’s outside apps';
  // First: a purpose may be named like the last part of another page.
  if (path?.startsWith('/apps/sharing/')) return 'the permission request';
  if (path?.endsWith('/billing')) return 'the organization’s plan and invoices';
  if (path?.endsWith('/leavers')) return 'the people who left the organization';
  if (path?.endsWith('/staff-import')) return 'the organization’s staff import';
  if (path?.endsWith('/apps/people') && path.startsWith('/organizations/')) return 'jobs, guests and suppliers';
  if (path?.endsWith('/apps/report') && path.startsWith('/organizations/')) return 'who has access across the organization';
  if (path && /^\/organizations\/[^/]+\/apps\/[^/]+\/reviews$/.test(path)) return 'the app’s access reviews';
  if (path && /^\/organizations\/[^/]+\/apps\/[^/]+\/rules$/.test(path)) return 'the app’s job rules';
  if (path && /^\/organizations\/[^/]+\/apps\/./.test(path)) return 'the app’s access page';
  if (path?.endsWith('/apps') && path.startsWith('/organizations/')) return 'the organization’s apps';
  if (path?.endsWith('/listing') && path.startsWith('/organizations/')) return 'the organization’s public listing';
  if (path?.startsWith('/organizations/')) return 'the organization page';
  if (path?.endsWith('/grants')) return 'the app’s entry grants';
  if (path?.startsWith('/apps/enter/')) return 'your question to the app';
  if (path === '/accounts' || path?.startsWith('/accounts?')) return 'your accounts in this browser';
  if (path?.startsWith('/apps/open/')) return 'the app you came from';
  if (path?.startsWith('/apps/connected/')) return 'your choice of organization';
  if (path?.endsWith('/insights')) return 'the app’s insights';
  if (path?.endsWith('/market')) return 'the market insights';
  if (path?.startsWith('/apps/agents/')) return 'the AI agent';
  if (/^\/apps\/manage\/[^/]+\/agents$/.test(path ?? '')) return 'the services and agents that use the app';
  if (path?.endsWith('/listing')) return 'the app’s description and listing';
  if (path?.endsWith('/support')) return 'the app’s support contact';
  if (path?.startsWith('/apps/manage/') && path.endsWith('/companies')) return 'the companies using your app';
  if (path?.startsWith('/apps/manage/') && path.endsWith('/change')) return 'the change to your app';
  if (path?.endsWith('/keys')) return 'the app’s keys';
  if (path?.startsWith('/apps/manage/') && path.endsWith('/notices')) return 'the app’s access change notices';
  if (path?.endsWith('/connection')) return 'the app’s connection page';
  if (path?.startsWith('/apps/manage/agents/')) return 'the service or AI agent';
  if (path?.startsWith('/apps/manage/') && !accountPages.has(path)) return 'the application request';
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
  if (/^\/admin(?:\/(?:people|operators|organizations|applications|activations|audit|registration|directory|ai|billing|speed|legal|approvals|changes|deletion-requests|recovery-requests|owner-requests|invitation-reports|agents|outside-companies))?$/.test(value)) return value;
  const match = /^\/admin\/(people|organizations|applications|activations)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/(sessions|relationships|roles|readiness|launch|logo|pictures|signup|suspension|staff-import))?$/i.exec(value);
  if (!match) return null;
  const [, section, id, child] = match.map(part => part?.toLowerCase());
  if (child && !(section === 'people' && ['sessions', 'relationships', 'roles'].includes(child)) &&
      !(section === 'organizations' && ['staff-import', 'suspension'].includes(child)) &&
      !(section === 'applications' && ['readiness', 'launch', 'logo', 'pictures', 'signup', 'suspension'].includes(child))) return null;
  return `/admin/${section}/${id}${child ? `/${child}` : ''}`;
}

/** The flow cookie is sealed by login; callback revalidates its local target. */
export function sealedLoginReturn(value: unknown): string | null {
  return invitationLoginReturn(value) ?? accountLoginReturn(value) ?? operatorLoginReturn(value);
}

export function operatorVerificationHref(value: unknown): string {
  return `/auth/login?${new URLSearchParams({ intent: 'operator', returnTo: operatorLoginReturn(value) ?? '/admin' })}`;
}

/** Ordinary sign-in that returns to any sealed continuation, or to the default account landing. */
export function loginHref(value: unknown): string {
  const returnTo = sealedLoginReturn(value);
  return returnTo ? `/auth/login?${new URLSearchParams({ returnTo })}` : '/auth/login';
}

/** Names the continuation without displaying an identifier. */
export function loginReturnDestination(value: unknown): string {
  if (invitationLoginReturn(value)) return 'the invitation';
  if (accountLoginReturn(value)) return accountLoginDestination(value);
  if (operatorLoginReturn(value)) return 'the operator console';
  return 'your account';
}

/** A form posted after its session ended is never replayed or carried through
 * sign-in. The person is told that nothing was saved, then signs in and
 * deliberately repeats it on the originating page. */
export function actionNotSavedPath(page: unknown): string {
  const returnTo = sealedLoginReturn(page);
  return `/?${new URLSearchParams({ notice: 'action_not_saved', ...(returnTo ? { returnTo } : {}) })}`;
}

export function actionNotSavedRedirect(page: unknown, expectedOrigin: string): Response {
  return new Response(null, { status: 303, headers: { location: new URL(actionNotSavedPath(page), expectedOrigin).href,
    'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' } });
}

/** Sign-in from a console gate returns to that queryless page, which still checks operator access and step-up. */
export function consoleLoginHref(returnTo: unknown, switchPerson = false): string {
  const path = operatorLoginReturn(returnTo), query = new URLSearchParams();
  if (switchPerson) query.set('intent', 'switch');
  if (path) query.set('returnTo', path);
  return `/auth/login${query.size ? '?' + query : ''}`;
}
