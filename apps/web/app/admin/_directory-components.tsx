import Link from 'next/link';
import { adminNextHref } from '@/lib/admin-model';
import { adminDirectoryFirstHref, type AdminDirectoryKind } from '@/lib/admin-directory-model';

export function AdminDirectorySearch({ kind, q, status }: { kind: AdminDirectoryKind; q: unknown; status: unknown }) {
  const options = kind === 'applications' ? ['requested', 'active', 'suspended', 'cancelled'] : ['active', 'suspended'];
  return <form className="context-form admin-search" method="get" action={`/admin/${kind}`} role="search">
    <label htmlFor="admin-query">{kind === 'people' ? 'Name, or start of the AccessLobby ID' : kind === 'organizations' ? 'Organization name or ID' : 'Application name or client ID'}</label>
    <div className="admin-search-controls"><input id="admin-query" name="q" type="search" maxLength={120} autoCapitalize="none" spellCheck={false}
      defaultValue={typeof q === 'string' && q.length <= 120 ? q : ''} />
      <label htmlFor="admin-status">Status</label><select id="admin-status" name="status" defaultValue={typeof status === 'string' && options.includes(status) ? status : ''}>
        <option value="">All statuses</option>{options.map(value => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
      </select><button className="button button-primary" type="submit">Apply filters</button><Link className="button button-secondary" href={`/admin/${kind}`}>Clear</Link></div>
    {kind === 'people' && <small>Enter at least two letters of a name, or four characters of an ID.</small>}
  </form>;
}

export function AdminDirectoryPagination({ kind, q, status, nextCursor }: {
  kind: AdminDirectoryKind; q: unknown; status: unknown; nextCursor: string | null;
}) {
  const next = nextCursor ? adminNextHref(kind, q, nextCursor, status) : null;
  const first = adminDirectoryFirstHref(kind, q, status);
  return <div className="context-actions" role="group" aria-label="Results pagination">
    {next ? <Link className="button button-secondary" href={next}>Next page</Link> : <p className="hero-note">End of these results.</p>}
    {first && <Link className="text-link" href={first}>First page</Link>}
  </div>;
}
