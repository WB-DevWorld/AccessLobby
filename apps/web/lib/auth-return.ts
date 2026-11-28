/** Invitation UUIDs are the only local login return currently supported. */
export function invitationLoginReturn(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^\/invitations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value);
  return match ? `/invitations/${match[1].toLowerCase()}` : null;
}
