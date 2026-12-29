import { cache } from 'react';
import { adminUuid } from './admin-model';

/** NAM-002: the one way to show who a person is. Every operator answer brings the names of the
 * people in it as `personNames`; they are kept for this one request and read by PersonName. */
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Enough of the ID to tell apart two people who have the same name. */
export const shortPersonId = (personId: string) => personId.slice(0, 8);
/** "Ama Mensah" gives AM; one word gives its first letter. */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word));
  const first = (word?: string) => word?.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? '';
  return first(words[0]) + (words.length > 1 ? first(words.at(-1)) : '');
}
/** For labels a screen reader reads, and for sentences without markup. */
export const personText = (personId: string, name?: string | null) => name ? `${name}, ID ${shortPersonId(personId)}` : `person with ID ${shortPersonId(personId)}`;
/** A name as the API stores it: 2 to 80 characters without control or direction characters. */
export const shownName = (value: unknown): value is string => typeof value === 'string' && [...value].length >= 2 && [...value].length <= 80 &&
  !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value);

/** Names that cannot be read are left out: the page then shows part of the ID, never a guess. */
export function readPersonNames(answer: unknown): Map<string, string> {
  const names = new Map<string, string>();
  if (record(answer) && Array.isArray(answer.personNames)) for (const item of answer.personNames) {
    if (record(item) && adminUuid(item.personId) && shownName(item.name)) names.set(item.personId.toLowerCase(), item.name);
  }
  return names;
}

const requestNames = cache(() => new Map<string, string>());
export function rememberPersonNames(answer: unknown): void {
  const known = requestNames();
  for (const [id, name] of readPersonNames(answer)) known.set(id, name);
}
export const rememberedPersonName = (personId: string): string | null => requestNames().get(personId.toLowerCase()) ?? null;
