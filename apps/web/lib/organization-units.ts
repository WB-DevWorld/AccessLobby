import { actionFailurePage } from './action-failure';
import { boundedForm } from './admin-action';
import { actionNotSavedRedirect } from './auth-return';
import { capabilities, type Capability } from './company-access';
import { workspacePath, workspaceUuid, type OrganizationRole } from './organization-workspace';

/** UNIT-001: an organization's branches, departments and teams. UNIT-002: apps given to a whole one. */
export const organizationUnitsContract = 'accesslobby.organization-units.v0.1';
export const unitAppRulesContract = 'accesslobby.unit-app-rules.v0.1';
export const ruleRenewalsContract = 'accesslobby.rule-renewals.v0.1';
export const unitKinds = ['branch', 'department', 'team'] as const;
export type UnitKind = typeof unitKinds[number];
export const unitKindLabels: Record<UnitKind, string> = { branch: 'Branch', department: 'Department', team: 'Team' };
export type OrganizationUnit = { id: string; parentId: string | null; kind: UnitKind; name: string; revision: string;
  memberCount: number; viewerIsMember: boolean; viewerIsLead: boolean };
export type OrganizationStructure = { organizationName: string; viewerRole: OrganizationRole; units: OrganizationUnit[] };
export type UnitPerson = { personId: string; role: OrganizationRole; isLead: boolean };
export type UnitPeople = { people: UnitPerson[]; nextCursor: string | null };
export type UnitAppRule = { id: string; applicationName: string; capabilities: Capability[]; days: number; renews: boolean; endingSoon: number;
  firstEnd: string | null };
export type UnitApps = { rules: UnitAppRule[]; available: { installationId: string; applicationName: string }[] };
export type UnitPeopleFilters = { after?: string; personIdPrefix?: string; name?: string };
export type UnitLoad<T> = { state: 'ready'; data: T } | { state: 'signed-out' | 'not-found' | 'unavailable' };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => workspaceUuid(v) && v === v.toLowerCase();
const role = (v: unknown): v is OrganizationRole => v === 'owner' || v === 'administrator' || v === 'member';
const kind = (v: unknown): v is UnitKind => typeof v === 'string' && (unitKinds as readonly string[]).includes(v);
const capability = (v: unknown): v is Capability => typeof v === 'string' && (capabilities as readonly string[]).includes(v);
const days = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 400;
const revision = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,17}$/.test(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 2 && [...v].length <= max && !/[\x00-\x1f\x7f]/.test(v);
const personPrefix = (v: string) => /^[0-9a-f-]{4,36}$/.test(v) && [...v].every((c, i) => [8, 13, 18, 23].includes(i) === (c === '-'));

export const structurePath = (organizationId: string) => `${workspacePath(organizationId)}/structure`;
export const unitPath = (organizationId: string, unitId: string) => `${structurePath(organizationId)}/${unitId.toLowerCase()}`;

export function parseStructure(value: unknown, organizationId: string): OrganizationStructure | null {
  if (!record(value) || value.contract !== organizationUnitsContract || !record(value.organization) || value.organization.id !== organizationId.toLowerCase() ||
      !text(value.organization.name, 120) || !role(value.viewerRole) || !Array.isArray(value.units) || value.units.length > 200) return null;
  const units: OrganizationUnit[] = [];
  for (const item of value.units) {
    if (!record(item) || !id(item.id) || !(item.parentId === null || id(item.parentId)) || !kind(item.kind) || !text(item.name, 80) ||
        !revision(item.revision) || !Number.isSafeInteger(item.memberCount) || (item.memberCount as number) < 0 ||
        typeof item.viewerIsMember !== 'boolean' || typeof item.viewerIsLead !== 'boolean') return null;
    units.push({ id: item.id, parentId: item.parentId, kind: item.kind, name: item.name, revision: item.revision,
      memberCount: item.memberCount as number, viewerIsMember: item.viewerIsMember, viewerIsLead: item.viewerIsLead });
  }
  // Every unit must hang from the top: a missing holder or a loop is an answer we cannot draw truthfully.
  if (new Set(units.map(unit => unit.id)).size !== units.length || arrangeUnits(units).length !== units.length) return null;
  return { organizationName: value.organization.name, viewerRole: value.viewerRole, units };
}

export type PlacedUnit = OrganizationUnit & { depth: number; path: string };
/** Depth-first order, each with its level and full path, such as "Accra › Sales". */
export function arrangeUnits(units: OrganizationUnit[]): PlacedUnit[] {
  const inside = new Map<string | null, OrganizationUnit[]>();
  for (const unit of units) inside.set(unit.parentId, [...inside.get(unit.parentId) ?? [], unit]);
  const walk = (parentId: string | null, depth: number, before: string): PlacedUnit[] => (inside.get(parentId) ?? []).flatMap(unit => {
    const path = before ? `${before} › ${unit.name}` : unit.name;
    return [{ ...unit, depth, path }, ...walk(unit.id, depth + 1, path)];
  });
  return walk(null, 0, '');
}
/** Where a unit of this kind may sit. `moving` leaves out the unit itself and everything inside it. */
export function unitPlaces(units: PlacedUnit[], unitKind: UnitKind, moving?: string): PlacedUnit[] {
  const inside = new Set<string>(moving ? [moving] : []);
  for (const unit of units) if (unit.parentId && inside.has(unit.parentId)) inside.add(unit.id);
  return units.filter(unit => !inside.has(unit.id) && unitKinds.indexOf(unit.kind) <= unitKinds.indexOf(unitKind));
}

export function parseUnitPeople(value: unknown, organizationId: string, unitId: string, list: 'members' | 'candidates', filters: UnitPeopleFilters): UnitPeople | null {
  if (!record(value) || value.contract !== organizationUnitsContract || value.organizationId !== organizationId.toLowerCase() ||
      value.unitId !== unitId.toLowerCase() || value.list !== list || !Array.isArray(value.people) || value.people.length > 25) return null;
  const people: UnitPerson[] = [];
  for (const item of value.people) {
    if (!record(item) || !id(item.personId) || !role(item.role) || typeof item.isLead !== 'boolean' || list === 'candidates' && item.isLead ||
        item.personId <= (people.at(-1)?.personId ?? filters.after ?? '') || filters.personIdPrefix && !item.personId.startsWith(filters.personIdPrefix)) return null;
    people.push({ personId: item.personId, role: item.role, isLead: item.isLead });
  }
  if (value.nextCursor !== null && (people.length !== 25 || value.nextCursor !== people.at(-1)!.personId)) return null;
  return { people, nextCursor: value.nextCursor as string | null };
}

export function parseUnitApps(value: unknown, organizationId: string, unitId: string): UnitApps | null {
  if (!record(value) || value.contract !== unitAppRulesContract || value.organizationId !== organizationId.toLowerCase() ||
      value.unitId !== unitId.toLowerCase() || !Array.isArray(value.rules) || !Array.isArray(value.available) ||
      value.rules.length + value.available.length > 100) return null;
  const rules: UnitAppRule[] = [], available: UnitApps['available'] = [];
  for (const item of value.rules) {
    if (!record(item) || !id(item.id) || !text(item.applicationName, 120) || !days(item.days) || !Array.isArray(item.capabilities) ||
        !item.capabilities.length || !item.capabilities.every(capability) || typeof item.renews !== 'boolean' || !Number.isSafeInteger(item.endingSoon) ||
        (item.endingSoon as number) < 0 || !(item.firstEnd === null || (typeof item.firstEnd === 'string' && item.firstEnd.length <= 40 &&
          Number.isFinite(Date.parse(item.firstEnd))))) return null;
    rules.push({ id: item.id, applicationName: item.applicationName, capabilities: item.capabilities, days: item.days, renews: item.renews,
      endingSoon: item.endingSoon as number, firstEnd: item.firstEnd as string | null });
  }
  for (const item of value.available) {
    if (!record(item) || !id(item.installationId) || !text(item.applicationName, 120)) return null;
    available.push({ installationId: item.installationId, applicationName: item.applicationName });
  }
  return { rules, available };
}

export type UnitPageQuery = { people: UnitPeopleFilters; candidates: UnitPeopleFilters; notice?: string };
export function parseUnitPageQuery(value: Record<string, string | string[] | undefined>): UnitPageQuery | null {
  const query: UnitPageQuery = { people: {}, candidates: {} };
  for (const [key, source] of Object.entries(value)) {
    if (typeof source !== 'string') return null;
    if (key === 'notice') { query.notice = source; continue; }
    if (!['find', 'after', 'addFind', 'addAfter'].includes(key)) return null;
    if (!source) continue;
    const item = source.trim(), target = key.startsWith('add') ? query.candidates : query.people;
    if (key === 'after' || key === 'addAfter') { if (!id(item)) return null; target.after = item.toLowerCase(); }
    // One box: a piece of an ID has a digit in it, anything else is a name.
    else if (/\d/.test(item) && personPrefix(item.toLowerCase())) target.personIdPrefix = item.toLowerCase();
    else { if ([...item].length > 80 || /[\u0000-\u001f\u007f]/.test(item)) return null; target.name = item; }
  }
  return query;
}

type Fetcher = (path: string) => Promise<Response>;
async function load<T>(path: string, parse: (value: unknown) => T | null, api: Fetcher): Promise<UnitLoad<T>> {
  try {
    const response = await api(path);
    if (response.status === 401) return { state: 'signed-out' };
    if (response.status === 404 || response.status === 403) return { state: 'not-found' };
    const data = response.status === 200 ? parse(await response.json()) : null;
    return data ? { state: 'ready', data } : { state: 'unavailable' };
  } catch (error) { return { state: error instanceof Error && error.message === 'signed_out' ? 'signed-out' : 'unavailable' }; }
}
export const loadStructure = (organizationId: string, api: Fetcher) =>
  load(`/v1/organizations/${organizationId}/units`, value => parseStructure(value, organizationId), api);
export const loadUnitPeople = (organizationId: string, unitId: string, list: 'members' | 'candidates', filters: UnitPeopleFilters, api: Fetcher) =>
  load(`/v1/organizations/${organizationId}/units/${unitId}/people?${new URLSearchParams({ list, ...filters })}`,
    value => parseUnitPeople(value, organizationId, unitId, list, filters), api);
export const loadUnitApps = (organizationId: string, unitId: string, api: Fetcher) =>
  load(`/v1/organizations/${organizationId}/units/${unitId}/app-rules`, value => parseUnitApps(value, organizationId, unitId), api);

const done: Record<string, string> = {
  created: 'Added. You can add people to it now.', saved: 'Changes saved.', closed: 'Closed. The people in it are still members of the organization.',
  add: 'People added.', remove: 'Person removed. They are still a member of the organization.',
  set_lead: 'Marked as lead.', clear_lead: 'No longer marked as lead.', given: 'App given. Everyone here has it now, and anyone added later gets it when they join.',
  stopped: 'Stopped. What it gave the people here has ended.', unchanged: 'Nothing needed to change.',
  renewed: 'Renewed. What the app gives the people here now lasts its days from today.',
};
const refused: Record<string, string> = {
  invalid_unit: 'Choose a kind and where it sits, then try again.',
  invalid_unit_name: 'Enter a name between 2 and 80 characters.',
  unit_name_taken: 'Something in the same place already has that name. Choose another name or another place.',
  unit_kind_not_allowed_here: 'It cannot sit there. A branch can only be inside a branch, and a department inside a branch or department. A team can be inside any of them.',
  unit_inside_itself: 'It cannot sit inside itself or inside something it contains.',
  unit_too_deep: 'That would make more than six levels. Choose a place higher up.',
  unit_parent_not_found: 'The place you chose has been closed. Choose another place.',
  too_many_units: 'An organization can have up to 200 branches, departments and teams. Close one that is no longer used first.',
  stale_unit: 'Someone changed this after you opened the page, so your change was not saved. Check it below, then try again.',
  unit_has_units: 'Move or close everything inside it first.',
  unit_not_found: 'That branch, department or team is closed or no longer available.',
  unit_person_not_member: 'Nobody was added, because at least one of the people you chose is no longer an active member of this organization.',
  person_not_in_unit: 'That person is no longer listed here.',
  invalid_unit_app_rule: 'Choose an app, at least one thing they can do, and between 1 and 400 days.',
  unit_app_rule_exists: 'This app is already given here. Stop it first if you want to give it differently.',
  unit_app_rule_too_large: 'An app can be given at once to up to 500 people. Give it to smaller teams instead.',
  unit_app_rule_not_found: 'That was already stopped or is no longer available.',
  installation_not_found: 'That app is no longer available to this organization.',
  choose_people: 'Choose at least one person first.',
  membership_permission_denied: 'Your current organization role cannot make this change. Ask an owner or administrator.',
  organization_not_found: 'This organization is unavailable to your account.',
  unavailable: 'The result could not be confirmed. Check the current page before trying again.',
};
/** Fixed wording only; a code we do not know shows nothing. */
export function unitNotice(code: string | undefined): { success: boolean; text: string } | null {
  if (code && Object.hasOwn(done, code)) return { success: true, text: done[code]! };
  return code && Object.hasOwn(refused, code) ? { success: false, text: refused[code]! } : null;
}

const headers = { 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' };
const refuse = (message: string, status: number) => actionFailurePage(message, status, headers);
type Dependencies = { hasSession: () => Promise<boolean>; api: (path: string, init: { method: string; body: object }) => Promise<Response> };
const repeated: Record<string, string> = { people: 'personId', 'give-app': 'capability' };
const fields: Record<string, string[]> = { create: ['intent', 'kind', 'name', 'parentId'], update: ['intent', 'unitId', 'expectedRevision', 'name', 'parentId'],
  close: ['intent', 'unitId', 'expectedRevision'], 'give-app': ['intent', 'unitId', 'installationId', 'days'],
  'stop-app': ['intent', 'unitId', 'ruleId'], 'renew-app': ['intent', 'unitId', 'ruleId'], people: ['intent', 'unitId', 'change'] };
const optional: Record<string, string[]> = { 'give-app': ['renews'] };

/** /organizations/[id]/structure/action: one form, one API change, one confirmed answer. */
export async function handleOrganizationUnitAction(request: Request, expectedOrigin: string, sourceId: unknown, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return refuse('Method not allowed', 405);
  if (request.headers.get('origin') !== expectedOrigin) return refuse('Origin rejected', 403);
  if (!workspaceUuid(sourceId)) return refuse('Organization unavailable', 404);
  const organizationId = sourceId.toLowerCase(), home = structurePath(organizationId);
  let signedIn: boolean;
  try { signedIn = await dependencies.hasSession(); } catch { return refuse('Account unavailable', 503); }
  if (!signedIn) return actionNotSavedRedirect(home, expectedOrigin);
  const form = await boundedForm(request), intent = form?.get('intent') ?? '';
  if (!form || !Object.hasOwn(fields, intent) || fields[intent]!.some(key => form.getAll(key).length !== 1) ||
      (optional[intent] ?? []).some(key => form.getAll(key).length > 1) ||
      [...form.keys()].some(key => !fields[intent]!.includes(key) && repeated[intent] !== key && !(optional[intent] ?? []).includes(key))) return refuse('Invalid structure form', 400);
  const unitId = form.get('unitId')?.toLowerCase() ?? null, parentId = form.get('parentId')?.toLowerCase() || null, change = form.get('change') ?? '';
  if (intent !== 'create' && !id(unitId) || parentId !== null && !id(parentId) || intent === 'create' && !kind(form.get('kind')) ||
      intent === 'people' && !['add', 'remove', 'set_lead', 'clear_lead'].includes(change) ||
      (intent === 'update' || intent === 'close') && !revision(form.get('expectedRevision'))) return refuse('Invalid structure form', 400);
  const page = unitId ? unitPath(organizationId, unitId) : home;
  const go = (path: string, notice: string) => new Response(null, { status: 303, headers: { ...headers,
    location: new URL(`${path}?notice=${encodeURIComponent(notice)}`, expectedOrigin).href } });
  const personIds = form.getAll('personId').map(value => value.toLowerCase());
  if (intent === 'people') {
    if (!personIds.length) return go(page, 'choose_people');
    if (personIds.length > 25 || !personIds.every(id)) return refuse('Invalid structure form', 400);
  }
  const picked = form.getAll('capability'), length = Number(form.get('days') || NaN), installationId = form.get('installationId')?.toLowerCase(), ruleId = form.get('ruleId')?.toLowerCase();
  const renews = form.get('renews');
  if (intent === 'give-app' && (!id(installationId) || !days(length) || !picked.length || !picked.every(capability) || new Set(picked).size !== picked.length ||
      (renews !== null && renews !== 'yes'))) {
    return go(page, 'invalid_unit_app_rule');
  }
  if ((intent === 'stop-app' || intent === 'renew-app') && !id(ruleId)) return refuse('Invalid structure form', 400);
  const base = `/v1/organizations/${organizationId}/units`, name = form.get('name') ?? '', expectedRevision = form.get('expectedRevision');
  const [method, path, body] = intent === 'create' ? ['POST', base, { kind: form.get('kind'), name, parentId }] as const
    : intent === 'update' ? ['PATCH', `${base}/${unitId}`, { name, parentId, expectedRevision }] as const
      : intent === 'close' ? ['POST', `${base}/${unitId}/close`, { expectedRevision }] as const
        : intent === 'give-app' ? ['POST', `${base}/${unitId}/app-rules`, { installationId, capabilities: picked, days: length, renews: renews === 'yes' }] as const
        : intent === 'stop-app' ? ['POST', `${base}/${unitId}/app-rules/${ruleId}/retire`, {}] as const
        : intent === 'renew-app' ? ['POST', `${base}/${unitId}/app-rules/${ruleId}/renew`, {}] as const
        : ['POST', `${base}/${unitId}/people`, { change, personIds }] as const;
  try {
    const response = await dependencies.api(path, { method, body });
    if (response.status === 401) return actionNotSavedRedirect(page, expectedOrigin);
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = record(value) && typeof value.error === 'string' && Object.hasOwn(refused, value.error) ? value.error : 'unavailable';
      return go(code === 'unit_not_found' || code === 'organization_not_found' ? home : page, code);
    }
    // RENEW-001: a renewal answers with its own contract and the rule's id.
    if (intent === 'renew-app') return record(value) && value.contract === ruleRenewalsContract && value.ruleId === ruleId && typeof value.changed === 'boolean'
      ? go(page, value.changed ? 'renewed' : 'unchanged') : go(page, 'unavailable');
    const aboutApps = intent === 'give-app' || intent === 'stop-app';
    if (!record(value) || value.contract !== (aboutApps ? unitAppRulesContract : organizationUnitsContract) || value.organizationId !== organizationId) return go(page, 'unavailable');
    if (aboutApps) return value.unitId === unitId && id(value.id) && typeof value.changed === 'boolean'
      ? go(page, !value.changed ? 'unchanged' : intent === 'give-app' ? 'given' : 'stopped') : go(page, 'unavailable');
    if (intent === 'people') return value.unitId === unitId && value.change === change && Number.isSafeInteger(value.changed)
      ? go(page, value.changed === 0 ? 'unchanged' : change) : go(page, 'unavailable');
    if (!id(value.id) || typeof value.changed !== 'boolean' || unitId && value.id !== unitId) return go(page, 'unavailable');
    if (intent === 'create') return go(unitPath(organizationId, value.id), 'created');
    return intent === 'close' ? go(home, 'closed') : go(page, value.changed ? 'saved' : 'unchanged');
  } catch { return go(page, 'unavailable'); }
}
