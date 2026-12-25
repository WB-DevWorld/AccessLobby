/** DIR-005: what an owner can call their app. The website shows the same list
 * from apps/web/lib/application-categories.ts. Codes are stored, so they never
 * change; a new one needs no migration. */
export const applicationCategories: Readonly<Record<string, string>> = {
  business: 'Business and accounting', community: 'Messages and community', education: 'Education', events: 'Events and tickets',
  farming: 'Farming', finance: 'Money and payments', food: 'Food and drink', health: 'Health and wellbeing', jobs: 'Jobs and hiring',
  media: 'News, music and video', property: 'Homes and property', public: 'Government and public services', shopping: 'Shopping and selling',
  tools: 'Developer tools', travel: 'Travel and transport', other: 'Something else',
};
export const isApplicationCategory = (value: unknown): value is string => typeof value === 'string' && Object.hasOwn(applicationCategories, value);
/** Two apps that are both "something else" have nothing in common. */
export const relatingCategory = (value: string | null) => value === 'other' ? null : value;
