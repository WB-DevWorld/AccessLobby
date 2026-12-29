export type CurrentPerson = Readonly<{
  id: string;
  status: string;
  /** REC-001: someone used this person's recovery key and the request is still open. */
  accountRecoveryOpen?: true;
  /** MRG-001: this person's account is being joined with another one. */
  accountMergeOpen?: true;
  /** REG-002: the account is less than a day old, so its first visit is not interrupted. */
  newAccount?: true;
  /** OWN-003: a request for a new owner that this owner or administrator should know about. */
  ownerRequest?: Readonly<{ organizationId: string; organizationName: string; state: 'asked' | 'ended' | 'new_owner' }>;
}>;

export type CurrentIdentityResult =
  | Readonly<{ state: 'ready'; person: CurrentPerson }>
  | Readonly<{ state: 'signed-out' }>
  | Readonly<{ state: 'restricted' }>
  | Readonly<{ state: 'unavailable' }>;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownerRequest(value: unknown): CurrentPerson['ownerRequest'] | null {
  if (!isRecord(value) || typeof value.organizationId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.organizationId) ||
      typeof value.organizationName !== 'string' || !value.organizationName || value.organizationName.length > 120 ||
      (value.state !== 'asked' && value.state !== 'ended' && value.state !== 'new_owner')) return null;
  return { organizationId: value.organizationId, organizationName: value.organizationName, state: value.state };
}

export function parseCurrentPersonResponse(value: unknown): CurrentPerson | null {
  if (!isRecord(value) || !isRecord(value.person)) return null;

  const id = value.person.id;
  const status = value.person.status;

  if (typeof id !== 'string' || id.trim().length === 0) return null;
  if (typeof status !== 'string' || status.trim().length === 0) return null;

  const request = ownerRequest(value.ownerRequest);
  return { id: id.trim(), status: status.trim(), ...(value.accountRecoveryOpen === true ? { accountRecoveryOpen: true as const } : {}),
    ...(value.accountMergeOpen === true ? { accountMergeOpen: true as const } : {}),
    ...(value.newAccount === true ? { newAccount: true as const } : {}), ...(request ? { ownerRequest: request } : {}) };
}

export function formatIdentityStatus(status: string): string {
  return status
    .trim()
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}
