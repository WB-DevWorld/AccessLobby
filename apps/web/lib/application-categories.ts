/** DIR-005: what an owner can call their app. The API keeps the same list in
 * apps/api/src/application-categories.ts and refuses any other code. */
export const applicationCategories: Readonly<Record<string, string>> = {
  business: 'Business and accounting', community: 'Messages and community', education: 'Education', events: 'Events and tickets',
  farming: 'Farming', finance: 'Money and payments', food: 'Food and drink', health: 'Health and wellbeing', jobs: 'Jobs and hiring',
  media: 'News, music and video', property: 'Homes and property', public: 'Government and public services', shopping: 'Shopping and selling',
  tools: 'Developer tools', travel: 'Travel and transport', other: 'Something else',
};
export const isApplicationCategory = (value: unknown): value is string => typeof value === 'string' && Object.hasOwn(applicationCategories, value);
/** A code this page does not know yet is no reason to hide the app, so it counts as no category. */
export const knownCategory = (value: unknown): string | null => isApplicationCategory(value) ? value : null;
