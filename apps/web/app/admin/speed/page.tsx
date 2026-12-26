import { RetryButton } from '@/components/retry-button';
import { AvailabilityPanel, StatusBadge } from '@/components/ui';
import { getAdminContext, getAdminData } from '@/lib/admin';
import { parseSpeedReport, speedPageNames, speedText, speedVerdict, type SpeedFigure, type SpeedMetric } from '@/lib/page-speed';
import { AdminAccessState, AdminFrame, AdminTable, adminMetadata } from '../_components';

export const dynamic = 'force-dynamic';
export const metadata = { ...adminMetadata, title: 'Speed · Operator console' };

function Figure({ metric, figure }: { metric: SpeedMetric; figure: SpeedFigure }) {
  const verdict = speedVerdict(metric, figure), text = speedText(metric, figure);
  return <td><StatusBadge tone={verdict === 'Good' ? 'success' : verdict === 'Too few visits' ? 'neutral' : 'warning'}>{verdict}</StatusBadge>{text && <><br /><small>{text}</small></>}</td>;
}

/** SPD-001: counted, never followed. */
export default async function SpeedPage() {
  const context = await getAdminContext();
  if (context.state !== 'ready') return <AdminAccessState returnTo="/admin/speed" context={context} />;
  const data = await getAdminData('/v1/admin/page-speed', parseSpeedReport);
  return <AdminFrame active="speed" title="Speed for visitors" description="How fast the website was for real visits. Nobody is followed: only totals for each day are kept.">
    {!data ? <AvailabilityPanel title="The speed figures could not be loaded" description="Nothing has changed. Please try again." action={<RetryButton />} />
      : !data.pages.length ? <AvailabilityPanel title="No visits counted yet" description="Figures appear a minute or two after people visit the website." />
      : <>
        <p>Three in four visits in the last {data.periodDays} days did at least this well. A figure needs {data.minimum} visits.</p>
        <AdminTable label="Speed for each page"><thead><tr><th scope="col">Page</th><th scope="col">Main content shows</th><th scope="col">Answers a tap</th><th scope="col">Content jumps</th></tr></thead>
          <tbody>{data.pages.map(row => <tr key={row.page + row.device}><th scope="row">{speedPageNames[row.page]}<br /><small>{row.device === 'phone' ? 'Phone' : 'Computer'}</small></th>
            <Figure metric="load" figure={row.load} /><Figure metric="reply" figure={row.reply} /><Figure metric="shift" figure={row.shift} /></tr>)}</tbody></AdminTable>
      </>}
  </AdminFrame>;
}
