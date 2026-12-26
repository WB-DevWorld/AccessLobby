/** MID-001, MID-002: services and AI agents, for their owners and for operators. */
export const machineIdentitiesContract = 'accesslobby.machine-identities.v0.1';
export const adminMachineIdentitiesContract = 'accesslobby.admin-machine-identities.v0.1';
export const machineDays = [30, 90, 180, 365] as const;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const machineId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
export const machineReference = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(value);
const words = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
const when = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): value is T => typeof value === 'string' && (allowed as readonly string[]).includes(value);

const states = ['requested', 'approved', 'rejected', 'stopped', 'expired', 'owner_unavailable', 'responsible_person_needed', 'no_app_available'] as const;
const signInStates = ['waiting', 'ready', 'failed', 'closed'] as const;
export type MachineState = typeof states[number];
const otherAppStates = ['requested', 'allowed', 'paused', 'expired', 'refused', 'ended'] as const;
export type OtherAppState = typeof otherAppStates[number];
export const otherAppState = (value: unknown): value is OtherAppState => oneOf(value, otherAppStates);
export type MachineIdentity = { id: string; kind: 'service' | 'ai_agent'; name: string; purpose: string;
  owner: { type: 'person' | 'organization'; id: string; name: string | null }; responsiblePersonId: string; state: MachineState; version: number;
  createdAt: string; expiresAt: string; decidedAt: string | null; stoppedAt: string | null;
  applications: { id: string; name: string; access: 'read' | 'write'; available: boolean }[];
  /** MID-003: apps of other owners it asked for. */
  otherApplications: { id: string; clientId: string; name: string; access: 'read' | 'write'; state: OtherAppState; expiresAt: string | null }[];
  /** PLT-001: it may ask for the sign-in of new apps of its organization. */
  requestsApps: boolean;
  signIn: { clientId: string; status: typeof signInStates[number]; keyId: string; problem: string | null } | null };

export function parseMachineIdentity(value: unknown): MachineIdentity | null {
  if (!record(value) || !machineId(value.id) || !oneOf(value.kind, ['service', 'ai_agent']) || !words(value.name, 80) || !words(value.purpose, 500) ||
      !record(value.owner) || !oneOf(value.owner.type, ['person', 'organization']) || !machineId(value.owner.id) ||
      (value.owner.type === 'organization' && !words(value.owner.name, 120)) || !machineId(value.responsiblePersonId) || !oneOf(value.state, states) ||
      !Number.isSafeInteger(value.version) || !when(value.createdAt) || !when(value.expiresAt) || !(value.decidedAt === null || when(value.decidedAt)) ||
      !(value.stoppedAt === null || when(value.stoppedAt)) || !Array.isArray(value.applications) || value.applications.length > 20 ||
      !Array.isArray(value.otherApplications) || value.otherApplications.length > 1000 ||
      !(value.requestsApps === undefined || typeof value.requestsApps === 'boolean')) return null;
  const applications: MachineIdentity['applications'] = [];
  for (const item of value.applications) {
    if (!record(item) || !machineId(item.id) || !words(item.name, 120) || !oneOf(item.access, ['read', 'write']) || typeof item.available !== 'boolean') return null;
    applications.push({ id: item.id, name: item.name, access: item.access, available: item.available });
  }
  const otherApplications: MachineIdentity['otherApplications'] = [];
  for (const item of value.otherApplications) {
    if (!record(item) || !machineId(item.id) || typeof item.clientId !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(item.clientId) || !words(item.name, 120) ||
        !oneOf(item.access, ['read', 'write']) || !oneOf(item.state, otherAppStates) || !(item.expiresAt === null || when(item.expiresAt))) return null;
    otherApplications.push({ id: item.id, clientId: item.clientId, name: item.name, access: item.access, state: item.state, expiresAt: item.expiresAt });
  }
  let signIn: MachineIdentity['signIn'] = null;
  if (value.signIn !== null) {
    const item = value.signIn;
    if (!record(item) || item.clientId !== `machine-${value.id}` || !oneOf(item.status, signInStates) || typeof item.keyId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(item.keyId) ||
        !(item.problem === null || words(item.problem, 80))) return null;
    signIn = { clientId: item.clientId, status: item.status, keyId: item.keyId, problem: item.problem };
  }
  return { id: value.id, kind: value.kind, name: value.name, purpose: value.purpose,
    owner: { type: value.owner.type, id: value.owner.id, name: value.owner.type === 'organization' ? value.owner.name as string : null },
    responsiblePersonId: value.responsiblePersonId, state: value.state, version: value.version as number, createdAt: value.createdAt, expiresAt: value.expiresAt,
    decidedAt: value.decidedAt, stoppedAt: value.stoppedAt, applications, otherApplications, requestsApps: value.requestsApps === true, signIn };
}

export type MachineOwner = { organizationId: string | null; name: string | null; applications: { id: string; name: string }[] };
export type MachineIdentityList = { identities: MachineIdentity[]; truncated: boolean; owners: MachineOwner[] };
export function parseMachineIdentities(value: unknown): MachineIdentityList | null {
  if (!record(value) || value.contract !== machineIdentitiesContract || typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.identities) || value.identities.length > 100 || !Array.isArray(value.owners) || !value.owners.length || value.owners.length > 100) return null;
  const identities = value.identities.map(parseMachineIdentity), owners: MachineOwner[] = [];
  for (const item of value.owners) {
    if (!record(item) || !(item.organizationId === null ? item.name === null : machineId(item.organizationId) && words(item.name, 120)) ||
        !Array.isArray(item.applications) || item.applications.length > 100 ||
        !item.applications.every(app => record(app) && machineId(app.id) && words(app.name, 120))) return null;
    owners.push({ organizationId: item.organizationId as string | null, name: item.name as string | null, applications: item.applications as MachineOwner['applications'] });
  }
  return identities.every(item => item !== null) ? { identities, truncated: value.truncated, owners } : null;
}

const actions = ['created', 'approved', 'rejected', 'responsibility_taken', 'key_set', 'stopped', 'stopped_by_operator'] as const;
export type MachineIdentityDetail = { identity: MachineIdentity; history: { action: typeof actions[number]; occurredAt: string; actorPersonId: string | null }[] };
export function parseMachineIdentityDetail(value: unknown, id: string): MachineIdentityDetail | null {
  if (!record(value) || value.contract !== machineIdentitiesContract || !Array.isArray(value.history) || value.history.length > 100) return null;
  const identity = parseMachineIdentity(value.identity);
  if (identity?.id !== id) return null;
  const history: MachineIdentityDetail['history'] = [];
  for (const item of value.history) {
    if (!record(item) || !oneOf(item.action, actions) || !when(item.occurredAt) || !(item.actorPersonId === null || machineId(item.actorPersonId))) return null;
    history.push({ action: item.action, occurredAt: item.occurredAt, actorPersonId: item.actorPersonId });
  }
  return { identity, history };
}

export const adminMachineStatuses = ['requested', 'approved', 'stopped', 'rejected'] as const;
export type AdminMachineStatus = typeof adminMachineStatuses[number];
export type AdminMachineIdentity = MachineIdentity & { createdBy: string; approvable: boolean; decisionReference: string | null };
export type AdminMachineIdentities = { status: AdminMachineStatus; identities: AdminMachineIdentity[]; nextCursor: string | null };
export function parseAdminMachineIdentity(value: unknown): AdminMachineIdentity | null {
  const base = parseMachineIdentity(value);
  return base && record(value) && machineId(value.createdBy) && typeof value.approvable === 'boolean' && (value.decisionReference === null || machineReference(value.decisionReference))
    ? { ...base, createdBy: value.createdBy, approvable: value.approvable, decisionReference: value.decisionReference } : null;
}
export function parseAdminMachineIdentities(value: unknown): AdminMachineIdentities | null {
  if (!record(value) || value.contract !== adminMachineIdentitiesContract || !oneOf(value.status, adminMachineStatuses) || !Array.isArray(value.identities) ||
      value.identities.length > 25 || !(value.nextCursor === null || machineId(value.nextCursor))) return null;
  const identities = value.identities.map(parseAdminMachineIdentity);
  return identities.every(item => item !== null) ? { status: value.status, identities, nextCursor: value.nextCursor } : null;
}

export const machineKind = (kind: MachineIdentity['kind']) => kind === 'service' ? 'Service' : 'AI agent';
export const machineAccess = (access: 'read' | 'write') => access === 'read' ? 'Read only' : 'Read and change';
export const machineHistory: Record<typeof actions[number], string> = { created: 'Registered', approved: 'Approved by AccessLobby', rejected: 'Not approved by AccessLobby',
  responsibility_taken: 'New responsible person', key_set: 'Public key saved', stopped: 'Stopped', stopped_by_operator: 'Stopped by AccessLobby' };

/** What the owner needs to know: whether it works, why not, and who acts next. */
export function machineStatus(identity: MachineIdentity): { label: string; tone: 'success' | 'neutral' | 'warning'; text: string } {
  switch (identity.state) {
    case 'requested': return { label: 'Waiting for approval', tone: 'neutral', text: 'AccessLobby reviews it next. It cannot sign in yet. You can add its public key now.' };
    case 'rejected': return { label: 'Not approved', tone: 'neutral', text: 'AccessLobby did not approve it, so it cannot sign in. You can register a new one with changes.' };
    case 'stopped': return { label: 'Stopped', tone: 'neutral', text: 'It can no longer sign in or use any app. Register a new one if you need it again.' };
    case 'expired': return { label: 'Ended', tone: 'neutral', text: 'It reached its end date and can no longer sign in. Register a new one if you still need it.' };
    case 'owner_unavailable': return { label: 'Paused', tone: 'warning', text: 'Its owner is suspended. It works again when the owner is active.' };
    case 'responsible_person_needed': return { label: 'Paused', tone: 'warning', text: 'Its responsible person no longer manages this organization. It works again when an owner or administrator takes responsibility.' };
    case 'no_app_available': return { label: 'Paused', tone: 'warning', text: 'It has no app it may use now. It works when one of its owner’s apps is active, or when another app’s owner says yes.' };
    case 'approved': break;
  }
  switch (identity.signIn?.status) {
    case 'ready': return { label: 'Working', tone: 'success', text: 'It can sign in with its key and use the apps listed on this page.' };
    case 'waiting': return { label: 'Setting up sign-in', tone: 'neutral', text: identity.signIn.problem
      ? 'The sign-in service did not answer. AccessLobby keeps trying by itself.' : 'AccessLobby is setting up its key. This usually takes less than a minute.' };
    case 'failed': case 'closed': return { label: 'Sign-in not set up', tone: 'warning', text: 'Its sign-in could not be set up, and trying again will not help. Stop this one and register a new one.' };
    default: return { label: 'Needs a key', tone: 'warning', text: 'It is approved. Add its public key so that it can sign in.' };
  }
}

export const machineNotices: Record<string, { text: string; good?: true }> = {
  created: { good: true, text: 'Registered. AccessLobby reviews it next. You can add its public key now.' },
  key_set: { good: true, text: 'Public key saved. An earlier key no longer works.' },
  stopped: { good: true, text: 'Stopped. It can no longer sign in or use any app.' },
  responsibility_taken: { good: true, text: 'You are now the responsible person.' },
  unchanged: { good: true, text: 'Nothing needed to change.' },
  invalid_machine_identity: { text: 'Not saved. Give it a name, a purpose of at least 10 characters, and at least one app if it is yours personally. Only a service, not an AI agent, can ask for the sign-in of new apps.' },
  machine_identity_app_unavailable: { text: 'Not saved. One of those apps is no longer available to this owner.' },
  machine_identity_name_in_use: { text: 'Not saved. This owner already has one with that name.' },
  machine_identity_limit_reached: { text: 'Not saved. This owner already has 20. Stop one you no longer need first.' },
  machine_identity_changed: { text: 'Not saved. It changed while you had the page open. Check it below, then decide again.' },
  machine_identity_closed: { text: 'Not saved. It has been stopped, has ended or was not approved.' },
  machine_identity_not_found: { text: 'It was not found, or you no longer manage it.' },
  organization_not_found: { text: 'Not saved. You no longer manage that organization.' },
  app_requested: { good: true, text: 'Asked. The people who manage that app decide next.' },
  app_ended: { good: true, text: 'Ended. It can no longer use that app.' },
  invalid_machine_app_request: { text: 'Not sent. Enter the app’s client ID: lower-case letters, numbers, hyphens or underscores.' },
  machine_app_not_found: { text: 'Not sent. No active app has that client ID. Ask the app’s owner for it.' },
  machine_app_same_owner: { text: 'Not sent. That app has the same owner. Register a new service or agent and choose the app there.' },
  machine_app_refused_recently: { text: 'Not sent. That app’s owner said no less than 30 days ago.' },
  machine_app_limit_reached: { text: 'Not sent. It already has 20 apps of other owners. End one you no longer need first.' },
  machine_app_organization_required: { text: 'Not sent. Only a service or agent that belongs to an organization can ask, so that the app’s owner sees who is asking.' },
  machine_app_request_not_found: { text: 'That request was not found.' },
  machine_identity_not_approved: { text: 'Not sent. AccessLobby must approve it first.' },
  machine_key_is_private: { text: 'Not saved. That was a private key, which must never leave the service. Make a new pair and send only the public key.' },
  machine_key_in_use: { text: 'Not saved. Another service or agent uses that key. Each needs its own pair.' },
  invalid_machine_key: { text: 'Not saved. Paste one public key: P-256, or RSA of 2048 to 4096 bits.' },
  unavailable: { text: 'The result could not be confirmed. Check it below before trying again.' },
};
export const adminMachineNotices: Record<string, { text: string; good?: true }> = {
  approved: { good: true, text: 'Approved. It can sign in once its owner has added a key.' },
  rejected: { good: true, text: 'Not approved. The owner sees that decision.' },
  stopped: { good: true, text: 'Stopped. It can no longer sign in or use any app.' },
  unchanged: { good: true, text: 'That was already recorded.' },
  independent_reviewer_required: { text: 'Someone with no part in it must decide. You registered it, are responsible for it, or belong to its organization.' },
  machine_identity_changed: { text: 'It changed while you had the page open. Check it, then decide again.' },
  machine_identity_closed: { text: 'It was already decided or stopped.' },
  machine_identity_not_found: { text: 'It was not found.' },
  machine_identity_not_approvable: { text: 'It cannot be approved now. Its owner or responsible person is not active, or its end date has passed.' },
  invalid_reference: { text: 'Enter a change reference of 4 to 120 letters, numbers or . _ : / - characters.' },
  unavailable: { text: 'The result could not be confirmed. Check the list before trying again.' },
};
