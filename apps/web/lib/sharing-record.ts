import { connectionClientId } from './account-connections';
import { agentAccess, type AgentAccess } from './agent-permissions';
import { machineId } from './machine-identities';

/** CNS-006: what a person agreed to share with the apps they use today. */
export const sharingRecordContract = 'accesslobby.sharing-record.v0.1';
export const sharingRecordPage = '/apps/record';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const when = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const words = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum;
export type SharedApp = { clientId: string; name: string | null; firstConnectedAt: string; lastSignedInAt: string; disconnectedAt: string | null;
  organizationChoices: { organizationName: string | null; chosenAt: string }[];
  agentPermissions: { id: string; agentId: string; agentName: string; access: AgentAccess; allowedAt: string; expiresAt: string; endedAt: string | null }[] };

export function parseSharingRecord(value: unknown): { apps: SharedApp[]; truncated: boolean } | null {
  if (!record(value) || value.contract !== sharingRecordContract || typeof value.truncated !== 'boolean' || !Array.isArray(value.apps) || value.apps.length > 100) return null;
  const apps: SharedApp[] = [];
  for (const item of value.apps) {
    if (!record(item) || !connectionClientId(item.clientId) || !(item.name === null || words(item.name, 120)) || !when(item.firstConnectedAt) || !when(item.lastSignedInAt) ||
        !(item.disconnectedAt === null || when(item.disconnectedAt)) || !Array.isArray(item.organizationChoices) || !Array.isArray(item.agentPermissions)) return null;
    const organizationChoices: SharedApp['organizationChoices'] = [], agentPermissions: SharedApp['agentPermissions'] = [];
    for (const choice of item.organizationChoices) {
      if (!record(choice) || !when(choice.chosenAt) || !(choice.none === true ? choice.organizationName === null : words(choice.organizationName, 120))) return null;
      organizationChoices.push({ organizationName: choice.organizationName as string | null, chosenAt: choice.chosenAt });
    }
    for (const agent of item.agentPermissions) {
      if (!record(agent) || !machineId(agent.id) || !machineId(agent.agentId) || !words(agent.agentName, 80) || !agentAccess(agent.access) ||
          !when(agent.allowedAt) || !when(agent.expiresAt) || !(agent.endedAt === null || when(agent.endedAt))) return null;
      agentPermissions.push({ id: agent.id, agentId: agent.agentId, agentName: agent.agentName, access: agent.access, allowedAt: agent.allowedAt, expiresAt: agent.expiresAt, endedAt: agent.endedAt });
    }
    apps.push({ clientId: item.clientId, name: item.name, firstConnectedAt: item.firstConnectedAt, lastSignedInAt: item.lastSignedInAt, disconnectedAt: item.disconnectedAt, organizationChoices, agentPermissions });
  }
  return { apps, truncated: value.truncated };
}
