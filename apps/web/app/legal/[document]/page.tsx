import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Fragment, type ReactNode } from 'react';
import { PublicShell } from '@/components/public-shell';
import { getLegalLinks, legalDocuments, type LegalDocument } from '@/lib/legal-links';
import { legalFilePath, legalPages, ownLegalPage, type LegalBlock } from '@/lib/legal-text';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ document: string }> };
const known = (value: string): value is LegalDocument => (legalDocuments as readonly string[]).includes(value);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { document } = await params;
  if (!known(document)) return {};
  const page = legalPages[document];
  return { title: page.title.replace(/^AccessLobby /, '').replace(/^./, letter => letter.toUpperCase()), ...(page.draft ? { robots: { index: false } } : {}) };
}

/** Bold, code, points that are still open and links between the two documents. */
function inline(text: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/).map((part, index) => {
    const open = /^\*\*\[OWNER TO CONFIRM(?: with legal review)?(?::? ([^\]]+))?\.?\]\*\*$/.exec(part);
    if (open) return <em key={index}>Not decided yet{open[1] ? `: ${open[1].replace(/\.$/, '')}` : ''}.</em>;
    if (/^\*\*.+\*\*$/.test(part)) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (/^`.+`$/.test(part)) return <code key={index}>{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link) return legalFilePath[link[2]!] ? <a key={index} href={legalFilePath[link[2]!]}>{link[1]}</a> : link[1];
    // An email address is written in two pieces, so that Cloudflare does not hide it from visitors without scripts.
    return <Fragment key={index}>{...part.split(/(?=@)/)}</Fragment>;
  });
}

function Block({ block }: { block: LegalBlock }) {
  if (block.kind === 'heading') return block.level === 2 ? <h2 id={block.id}>{block.text}</h2> : <h3 id={block.id}>{block.text}</h3>;
  if (block.kind === 'paragraph') return <p>{inline(block.text)}</p>;
  if (block.kind === 'list') return <ul>{block.items.map(item => <li key={item}>{inline(item)}</li>)}</ul>;
  if (!block.head) return <dl className="legal-facts">{block.rows.map(([name, value]) => <div key={name}><dt>{inline(name!)}</dt><dd>{inline(value!)}</dd></div>)}</dl>;
  // On a phone each row becomes a small block with its own labels, so nothing scrolls sideways.
  return <table className="legal-table"><thead><tr>{block.head.map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
    <tbody>{block.rows.map(row => <tr key={row[0]}>{row.map((cell, index) => <td key={index} data-label={block.head![index]}>{inline(cell)}</td>)}</tr>)}</tbody></table>;
}

/** The stable address of each document (LEG-004): our own text, or the page an operator linked instead. */
export default async function LegalPage({ params }: Props) {
  const { document } = await params;
  if (!known(document)) notFound();
  const links = await getLegalLinks();
  if (!ownLegalPage(links[document].url)) redirect(links[document].url);
  const page = legalPages[document], headings = page.blocks.filter(block => block.kind === 'heading' && block.level === 2);
  return <PublicShell legal={links}><article className="reading-page legal-page"><h1>{page.title}</h1>
    {page.draft && <p className="context-alert" role="note"><strong>This is a draft and not in force.</strong> A lawyer has not reviewed it yet.</p>}
    <details className="information-details"><summary>On this page</summary><ul>{headings.map(block => block.kind === 'heading' && <li key={block.id}><a href={`#${block.id}`}>{block.text}</a></li>)}</ul></details>
    {page.blocks.map((block, index) => <Block key={index} block={block} />)}
  </article></PublicShell>;
}
