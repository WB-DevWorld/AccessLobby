/** INV-003: addresses in one request, also the most one person can invite in a day. */
export const emailListLimit = 50;
/** Splits typed text into different lower-case addresses and the pieces that are not one. The API checks again. */
export function emailList(value: string): { emails: string[]; invalid: string[] } {
  const parts = [...new Set(value.split(/[\s,;]+/).filter(Boolean).map(part => part.toLowerCase()))];
  const valid = (part: string) => part.length <= 254 && /^[^@<>"()]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(part);
  return { emails: parts.filter(valid), invalid: parts.filter(part => !valid(part)) };
}
