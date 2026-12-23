import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';

/** ORG-001: the rules every membership answer to an app follows. Kept free of
 * the stores, because the organization store itself applies them. */
const firstPartyClient = 'accesslobby-web';
const clientPattern = /^[a-z0-9_-]{1,80}$/;

export type OrganizationChoiceState = 'not_chosen' | 'chosen' | 'none' | 'ended';
export interface OrganizationChoiceRow { version: number; organization_id: string | null; chosen_at: Date }

/** Where an app sends a person to choose. A path on the AccessLobby website, never a caller-supplied URL. */
export const organizationChoicePath = (clientId: string) => `/apps/connected/${clientId}/organization`;

/** An app's answer is limited by the person's choice; AccessLobby's own website is not an app. */
export const choiceAppliesTo = (actor: AuthenticatedSubject | undefined): actor is AuthenticatedSubject =>
  !!actor && actor.client !== firstPartyClient && clientPattern.test(actor.client);

export async function latestOrganizationChoice(db: PoolClient, personId: string, clientId: string): Promise<OrganizationChoiceRow | null> {
  return (await db.query<OrganizationChoiceRow>(`SELECT version,organization_id,chosen_at FROM person_application_organization_choices
    WHERE person_id=$1 AND client_id=$2 ORDER BY version DESC LIMIT 1`, [personId, clientId])).rows[0] ?? null;
}

/**
 * The memberships an app may see. No answer yet: every row, as before this
 * feature. Otherwise only the chosen organization, and only while the
 * membership it was chosen in lasts: joining again later needs a new answer.
 */
export function chosenMemberships<T extends { id: string; joined_at: Date }>(rows: T[], choice: OrganizationChoiceRow | null): { state: OrganizationChoiceState; rows: T[] } {
  if (!choice) return { state: 'not_chosen', rows };
  if (choice.organization_id === null) return { state: 'none', rows: [] };
  const chosen = rows.filter(row => row.id === choice.organization_id && row.joined_at <= choice.chosen_at);
  return { state: chosen.length ? 'chosen' : 'ended', rows: chosen };
}
