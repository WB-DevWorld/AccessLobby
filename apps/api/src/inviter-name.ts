import { OrganizationError } from './organizations.js';

// C0/C1 controls, line/paragraph separators and bidirectional overrides can hide or reorder text.
const unsafeText = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
/** A link, an address or a phone number. */
const contactDetails = /:\/\/|www\.|@|[\p{L}\p{N}-]\.\p{L}{2,}|\d(?:[\s().+-]*\d){6}/iu;
export const hasContactDetails = (value: string) => contactDetails.test(value);

/** INV-002: the name an inviter chose to show, or null when they gave none.
 * Shown to the invited person as unchecked. It must not carry contact details,
 * which would turn an invitation into an advertisement or a phishing message. */
export function parseInviterName(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const name = typeof value === 'string' && value.length <= 400 ? value.trim() : '', length = [...name].length;
  if (length < 2 || length > 80 || unsafeText.test(name) || hasContactDetails(name)) throw new OrganizationError(400, 'invalid_inviter_name');
  return name;
}
