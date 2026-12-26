import type { LegalDocument } from './legal-link-defaults';
import { legalText } from './legal-text.generated';

/** The few Markdown shapes that docs/legal uses. Anything else stays plain text. */
export type LegalBlock =
  | { kind: 'heading'; level: 2 | 3; text: string; id: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; head: string[] | null; rows: string[][] };
export type LegalPage = { title: string; draft: boolean; blocks: LegalBlock[] };

const cells = (line: string) => line.replace(/^\||\|\s*$/g, '').split('|').map(cell => cell.trim());
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function parseLegalText(lines: readonly string[]): LegalPage {
  const page: LegalPage = { title: '', draft: lines.some(line => line.includes('DRAFT — NOT YET IN FORCE')), blocks: [] };
  for (let index = 0; index < lines.length;) {
    const take = (prefix: string) => {
      const taken: string[] = [];
      while (lines[index]?.startsWith(prefix)) taken.push(lines[index++]!);
      return taken;
    };
    const line = lines[index]!;
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length, text = heading[2]!;
      if (level === 1) page.title = text;
      else page.blocks.push({ kind: 'heading', level: level === 2 ? 2 : 3, text, id: slug(text) });
      index++;
    } else if (line.startsWith('> ')) take('> '); // The draft box is for editors; readers get the page's own notice.
    else if (line.startsWith('- ')) page.blocks.push({ kind: 'list', items: take('- ').map(item => item.slice(2)) });
    else if (line.startsWith('|')) {
      const [head, , ...rows] = take('|').map(cells);
      page.blocks.push({ kind: 'table', head: head!.some(Boolean) ? head! : null, rows });
    } else {
      if (line.trim()) page.blocks.push({ kind: 'paragraph', text: line });
      index++;
    }
  }
  return page;
}

export const legalPages: Record<LegalDocument, LegalPage> = { privacy: parseLegalText(legalText.privacy), terms: parseLegalText(legalText.terms) };

/** The two documents name each other by file. On the website each has its own page. */
export const legalFilePath: Record<string, string> = { 'privacy-notice.md': '/legal/privacy', 'terms-of-service.md': '/legal/terms' };

/** True when an address is this website's own legal page, so opening it must show the text and never redirect to itself. */
export function ownLegalPage(url: string, webBaseUrl = process.env.WEB_BASE_URL): boolean {
  if (/^\/legal\/(privacy|terms)$/.test(url)) return true;
  try {
    const target = new URL(url);
    return target.origin === new URL(webBaseUrl ?? '').origin && /^\/legal\/(privacy|terms)\/?$/.test(target.pathname);
  } catch { return false; }
}
