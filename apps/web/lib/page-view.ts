/** INS-003: tells the API that a person opened a directory page, so that it may count what the page shows. */
export const pageViewHeader = { 'x-accesslobby-page-view': '1' };
// CUBOT is a phone. Known robots, link previews and monitors name themselves. Others cannot be told apart, so the totals are approximate.
const robots = /(?<!cu)bot\b|crawl|spider|slurp|preview|headless|monitor|lighthouse|facebookexternalhit|whatsapp|curl|wget|python|http-?client|axios|node\b|^$/i;

/** False for a robot and for a page the browser only loads ahead of time. */
export function isPageView(headers: Pick<Headers, 'get'>): boolean {
  const early = ['purpose', 'sec-purpose'].some(name => (headers.get(name) ?? '').toLowerCase().includes('prefetch'));
  return !early && !robots.test(headers.get('user-agent') ?? '');
}
