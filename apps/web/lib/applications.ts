import { cache } from 'react';
import { identityApi } from '@/lib/current-identity';
import { validDescription } from '@/lib/application-directory';
import { safeApplicationLaunchUrl } from '@/lib/application-launch';
export type AvailableApplication = { id: string; clientId?: string; name: string; admission: 'authenticated_open' | 'grant_required';
  admitted?: boolean; signupClosed?: true; membersOnly?: true; grantEnded?: 'expired' | 'revoked'; launchUrl?: string; description?: string;
  /** DIR-003: this person's own record; nobody else is shown it. */
  favourite?: true; lastUsedAt?: string };

/** Optional text: an answer without it, or with text this page would not show, still lists the app. */
export function parseAvailableApplications(value: unknown): AvailableApplication[] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (body.contract !== 'accesslobby.applications.v0.1' || !Array.isArray(body.applications)) return null;
  const result: AvailableApplication[] = [];
  for (const source of body.applications) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
    const app = source as Record<string, unknown>;
    if (typeof app.id !== 'string' || typeof app.name !== 'string' ||
        (app.admission !== 'authenticated_open' && app.admission !== 'grant_required') ||
        (app.admitted !== undefined && typeof app.admitted !== 'boolean') ||
        (app.signupClosed !== undefined && (app.signupClosed !== true || app.admitted !== false)) ||
        (app.membersOnly !== undefined && (app.membersOnly !== true || app.admitted !== true)) ||
        (app.grantEnded !== undefined && ((app.grantEnded !== 'expired' && app.grantEnded !== 'revoked') || app.admitted !== false))) return null;
    // Old responses carry no admission result. Only open apps can infer entry;
    // an explicit denial always takes precedence over a navigation destination.
    const admitted = app.admitted === undefined ? app.admission === 'authenticated_open' : app.admitted;
    const launchUrl = admitted ? safeApplicationLaunchUrl(app.launchUrl) : null;
    // ADR 033: the app is not taking new members, and this person is not one yet.
    result.push({ id: app.id, ...(typeof app.clientId === 'string' && /^[a-z0-9_-]{1,80}$/.test(app.clientId) ? { clientId: app.clientId } : {}), name: app.name, admission: app.admission, admitted,
      ...(app.signupClosed === true ? { signupClosed: true as const } : {}),
      ...(app.membersOnly === true ? { membersOnly: true as const } : {}),
      ...(app.grantEnded ? { grantEnded: app.grantEnded as 'expired' | 'revoked' } : {}), ...(launchUrl ? { launchUrl } : {}),
      ...(validDescription(app.description) ? { description: app.description } : {}), ...(app.favourite === true ? { favourite: true as const } : {}),
      ...(typeof app.lastUsedAt === 'string' && app.lastUsedAt.length <= 40 && Number.isFinite(Date.parse(app.lastUsedAt)) ? { lastUsedAt: app.lastUsedAt } : {}) });
  }
  return result;
}

/** One read per page, however many parts of it show the apps. */
export const getAvailableApplications = cache(async (): Promise<AvailableApplication[] | null> => {
  try {
    const response = await identityApi('/v1/applications/visible');
    if (response.status !== 200) return null;
    return parseAvailableApplications(await response.json());
  } catch { return null; }
});
