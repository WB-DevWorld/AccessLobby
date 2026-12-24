import { insightText } from '@/lib/application-insights';
import { visibilityMeasures, type DirectoryVisibility, type VisibilityTotals } from '@/lib/directory-visibility';
import { DataRow, SurfaceCard } from './ui';

const date = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** INS-003: how often people were shown a listing and opened it. `subject` is what the reader manages. */
export function DirectoryVisibilitySection({ data, subject }: { data: DirectoryVisibility; subject: 'app' | 'organization' }) {
  const { periodDays, minimum, since, current, previous } = data;
  const rows = (totals: VisibilityTotals) => <dl>{visibilityMeasures.map(({ key, label }) => <DataRow key={key} label={label}>{insightText(totals[key], minimum)}</DataRow>)}</dl>;
  return <section aria-labelledby="directory-visibility"><h2 id="directory-visibility">In the public directory</h2>
    {!since ? <p role="status">Nothing has been counted yet. Totals appear after people next use the directory.</p> : <>
      <div className="context-grid">
        <SurfaceCard title={`Last ${periodDays} days`}>{rows(current)}</SurfaceCard>
        <SurfaceCard title={`${periodDays} days before that`}>{previous ? rows(previous)
          : <p>There is nothing to compare with yet. Counting started on {date(since)}.</p>}</SurfaceCard>
      </div>
      <details className="information-details"><summary>How the directory is counted</summary>
        <p>They count how many times the {subject} was shown or its page was opened, not how many people looked. Your own visits count too. Known robots, such as search engines, are left out, so the totals are approximate. The newest visits can take a few minutes to appear.</p>
        <p>These totals never say who looked or what they searched for. A total below {minimum} is shown as “Fewer than {minimum}”. Days are in UTC.</p>
      </details></>}
  </section>;
}
