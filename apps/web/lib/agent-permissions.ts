import { machineId, otherAppState, type OtherAppState } from './machine-identities';

/** MID-003: services and agents of others in an app. MID-004: AI agents acting for a person. */
export const applicationMachineAccessContract = 'accesslobby.application-machine-access.v0.1';
export const personAgentsContract = 'accesslobby.person-agents.v0.1';
export const appAccessDays = [30, 90, 180, 365] as const;
export const personAgentDays = [1, 7, 30, 90] as const;
export const personAgentsPage = '/apps/agents';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const words = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
const when = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const access = (value: unknown): value is Access => value === 'read' || value === 'write';
const client = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/.test(value);
export type Access = 'read' | 'write';
/** `ask`: read, and change only what the person says yes to each time (MID-005). */
export type AgentAccess = Access | 'ask';
export const agentAccess = (value: unknown): value is AgentAccess => access(value) || value === 'ask';
export const agentAccessLabel: Record<AgentAccess, string> = { read: 'Read only', ask: 'Read, and ask you before each change', write: 'Read and change' };

export const otherAppLabel: Record<OtherAppState, string> = { requested: 'Waiting for its owner', allowed: 'Allowed', paused: 'Paused', expired: 'Ended', refused: 'Not allowed', ended: 'Ended' };

export type AppService = { id: string; kind: 'service' | 'ai_agent'; name: string; purpose: string; organizationName: string; requestedAccess: Access; access: Access | null;
  state: OtherAppState; serviceWorking: boolean; requestedAt: string; expiresAt: string | null };
export type ApplicationMachineAccess = { application: { id: string; name: string }; truncated: boolean; services: AppService[] };
export function parseApplicationMachineAccess(value: unknown, applicationId: string): ApplicationMachineAccess | null {
  if (!record(value) || value.contract !== applicationMachineAccessContract || !record(value.application) || !machineId(value.application.id) ||
      value.application.id !== applicationId.toLowerCase() || !words(value.application.name, 120) || typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.services) || value.services.length > 100) return null;
  const services: AppService[] = [];
  for (const item of value.services) {
    if (!record(item) || !machineId(item.id) || (item.kind !== 'service' && item.kind !== 'ai_agent') || !words(item.name, 80) || !words(item.purpose, 500) ||
        !record(item.organization) || !words(item.organization.name, 120) || !access(item.requestedAccess) || !(item.access === null || access(item.access)) ||
        !otherAppState(item.state) || typeof item.serviceWorking !== 'boolean' || !when(item.requestedAt) || !(item.expiresAt === null || when(item.expiresAt)) ||
        (item.state === 'allowed' && (item.access === null || item.expiresAt === null))) return null;
    services.push({ id: item.id, kind: item.kind, name: item.name, purpose: item.purpose, organizationName: item.organization.name, requestedAccess: item.requestedAccess,
      access: item.access, state: item.state, serviceWorking: item.serviceWorking, requestedAt: item.requestedAt, expiresAt: item.expiresAt });
  }
  return { application: { id: value.application.id, name: value.application.name }, truncated: value.truncated, services };
}
export const appServiceNotices: Record<string, { text: string; good?: true }> = {
  approved: { good: true, text: 'Allowed. It can use the app until the end date, or until you end it.' },
  refused: { good: true, text: 'Not allowed. The organization sees your answer.' },
  ended: { good: true, text: 'Ended. It can no longer use the app.' },
  unchanged: { good: true, text: 'That was already your answer.' },
  machine_app_request_closed: { text: 'Not saved. It was already answered or taken back. Check it below.' },
  machine_app_service_unavailable: { text: 'Not saved. That service or agent has stopped or is not approved.' },
  machine_app_unavailable: { text: 'Not saved. This app is not active.' },
  machine_app_request_not_found: { text: 'That request was not found.' },
  unavailable: { text: 'The result could not be confirmed. Check it below before trying again.' },
};

const endReasons = ['stopped', 'replaced', 'disconnected', 'lapsed'] as const;
const permissionStates = ['allowed', 'paused', 'expired', 'ended'] as const;
export type AgentPermission = { id: string; agent: { id: string; name: string; organizationName: string | null }; application: { clientId: string; name: string }; access: AgentAccess;
  allowedAt: string; expiresAt: string; endedAt: string | null; endReason: typeof endReasons[number] | null; state: typeof permissionStates[number] };
function parsePermission(value: unknown): AgentPermission | null {
  if (!record(value) || !machineId(value.id) || !record(value.agent) || !machineId(value.agent.id) || !words(value.agent.name, 80) ||
      !(value.agent.organizationName === null || words(value.agent.organizationName, 120)) || !record(value.application) || !client(value.application.clientId) ||
      !words(value.application.name, 120) || !agentAccess(value.access) || !when(value.allowedAt) || !when(value.expiresAt) || !(value.endedAt === null || when(value.endedAt)) ||
      !(value.endReason === null || (endReasons as readonly unknown[]).includes(value.endReason)) || !(permissionStates as readonly unknown[]).includes(value.state) ||
      (value.state === 'ended') !== (value.endedAt !== null)) return null;
  return { id: value.id, agent: { id: value.agent.id, name: value.agent.name, organizationName: value.agent.organizationName },
    application: { clientId: value.application.clientId, name: value.application.name }, access: value.access, allowedAt: value.allowedAt, expiresAt: value.expiresAt,
    endedAt: value.endedAt, endReason: value.endReason as AgentPermission['endReason'], state: value.state as AgentPermission['state'] };
}
const permissions = (value: unknown): AgentPermission[] | null => {
  if (!Array.isArray(value) || value.length > 100) return null;
  const found = value.map(parsePermission);
  return found.every(item => item !== null) ? found : null;
};
const changeStates = ['waiting', 'allowed', 'refused', 'used', 'expired'] as const;
export type AgentChange = { id: string; agent: { id: string; name: string }; application: { name: string }; summary: string; requestedAt: string; answerBy: string; useBy: string | null; state: typeof changeStates[number] };
const changes = (value: unknown): AgentChange[] | null => {
  if (!Array.isArray(value) || value.length > 50) return null;
  const found: AgentChange[] = [];
  for (const item of value) {
    if (!record(item) || !machineId(item.id) || !record(item.agent) || !machineId(item.agent.id) || !words(item.agent.name, 80) || !record(item.application) || !words(item.application.name, 120) ||
        !words(item.summary, 300) || !when(item.requestedAt) || !when(item.answerBy) || !(item.useBy === null || when(item.useBy)) || !(changeStates as readonly unknown[]).includes(item.state)) return null;
    found.push({ id: item.id, agent: { id: item.agent.id, name: item.agent.name }, application: { name: item.application.name }, summary: item.summary, requestedAt: item.requestedAt,
      answerBy: item.answerBy, useBy: item.useBy, state: item.state as AgentChange['state'] });
  }
  return found;
};
export const agentChangeLabel: Record<AgentChange['state'], string> = { waiting: 'Waiting for you', allowed: 'You said yes, not used yet', refused: 'You said no', used: 'You said yes', expired: 'Ran out' };
export function parsePersonAgents(value: unknown): { permissions: AgentPermission[]; changes: AgentChange[]; truncated: boolean } | null {
  const waiting = record(value) ? changes(value.changes) : null, found = record(value) && value.contract === personAgentsContract && typeof value.truncated === 'boolean' ? permissions(value.permissions) : null;
  return found && waiting && { permissions: found, changes: waiting, truncated: (value as { truncated: boolean }).truncated };
}
export type PersonAgent = { agent: { id: string; name: string; purpose: string; organizationName: string | null; mine: boolean; expiresAt: string; working: boolean };
  applications: { clientId: string; name: string; access: Access }[]; permissions: AgentPermission[]; changes: AgentChange[] };
export function parsePersonAgent(value: unknown, id: string): PersonAgent | null {
  if (!record(value) || value.contract !== personAgentsContract || !record(value.agent) || value.agent.id !== id || !words(value.agent.name, 80) || !words(value.agent.purpose, 500) ||
      !(value.agent.organizationName === null || words(value.agent.organizationName, 120)) || typeof value.agent.mine !== 'boolean' || !when(value.agent.expiresAt) ||
      typeof value.agent.working !== 'boolean' || !Array.isArray(value.applications) || value.applications.length > 100) return null;
  const found = permissions(value.permissions), asked = changes(value.changes), applications: PersonAgent['applications'] = [];
  for (const item of value.applications) {
    if (!record(item) || !client(item.clientId) || !words(item.name, 120) || !access(item.access)) return null;
    applications.push({ clientId: item.clientId, name: item.name, access: item.access });
  }
  return found && asked && { agent: { id, name: value.agent.name, purpose: value.agent.purpose, organizationName: value.agent.organizationName, mine: value.agent.mine,
    expiresAt: value.agent.expiresAt, working: value.agent.working }, applications, permissions: found, changes: asked };
}
/** What the state of a permission means to the person who gave it. */
export function agentPermissionStatus(item: AgentPermission): { label: string; tone: 'success' | 'neutral' | 'warning'; text: string } {
  switch (item.state) {
    case 'allowed': return { label: 'Allowed', tone: 'success', text: '' };
    case 'paused': return { label: 'Paused', tone: 'warning', text: 'It cannot act for you now, because the agent, the app or your own entry to the app is not available.' };
    case 'expired': return { label: 'Ended', tone: 'neutral', text: 'The end date passed.' };
    case 'ended': return { label: 'Ended', tone: 'neutral', text: { stopped: 'You stopped it.', replaced: 'You gave a new answer.', disconnected: 'You disconnected the app.', lapsed: 'The end date passed.' }[item.endReason ?? 'stopped'] };
  }
}
export const personAgentNotices: Record<string, { text: string; good?: true }> = {
  allowed: { good: true, text: 'Allowed. Give the agent the permission number below so that it can act for you.' },
  stopped: { good: true, text: 'Stopped. It can no longer act for you there.' },
  unchanged: { good: true, text: 'It was already stopped.' },
  change_allowed: { good: true, text: 'You said yes to this one change. The agent can make it within the next hour.' },
  change_refused: { good: true, text: 'You said no. The agent cannot make this change.' },
  change_unchanged: { good: true, text: 'That was already your answer.' },
  agent_change_answered: { text: 'Not saved. You already gave another answer to this change. See it below.' },
  agent_change_expired: { text: 'Not saved. The time to answer has passed. The agent can ask again.' },
  agent_change_unavailable: { text: 'Not saved. The agent cannot act for you in that app now.' },
  agent_change_not_found: { text: 'That request was not found.' },
  invalid_agent_permission: { text: 'Not saved. Choose an app, what the agent may do and an end date.' },
  agent_app_unavailable: { text: 'Not saved. The agent cannot use that app now, or you no longer use it.' },
  agent_access_too_high: { text: 'Not saved. The agent itself may only read in that app.' },
  agent_permission_not_found: { text: 'That permission was not found.' },
  unavailable: { text: 'The result could not be confirmed. Check it below before trying again.' },
};
