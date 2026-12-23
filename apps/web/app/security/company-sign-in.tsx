import { ActionForm } from '@/components/action-form';
import { SurfaceCard } from '@/components/ui';
import type { CompanyLink } from '@/lib/company-sign-in';
import { signInActionHref } from '@/lib/sign-in-actions';

/** Shown only to people whose account a company can open (SSO-001), or when that is unknown to someone without a password. */
export function CompanySignInSection({ companies, hasPassword }: { companies: CompanyLink[] | null; hasPassword: boolean | null }) {
  if (!companies) return hasPassword === false ? <p className="context-alert" role="note">Your company sign-in could not be checked right now. Try again later.</p> : null;
  if (!companies.length) return null;
  return <section aria-labelledby="company-sign-in-heading" id="company-sign-in">
    <h2 id="company-sign-in-heading">Company sign-in</h2>
    <p>{companies.length === 1 ? 'This company’s own sign-in system' : 'Each of these companies’ own sign-in systems'} can open your AccessLobby account, including anything personal in it.</p>
    <div className="context-grid">{companies.map(({ slug, name }) => <SurfaceCard title={name} key={slug}>
      {hasPassword === false ? <>
        <p>This is how you sign in. To disconnect it, create a password first, so that you can still open your account.</p>
        <div className="context-actions"><a className="button button-secondary" href={signInActionHref('change-password')}>Create a password</a></div>
      </> : <details className="information-details"><summary>Disconnect {name}</summary>
        <p id={`company-scope-${slug}`}>You will sign in with your own password instead. Your account, apps and organizations stay as they are.</p>
        <ActionForm action="/security/company/action" method="post" className="context-form recorded-session-form" pendingLabel="Disconnecting…"
          confirmMessage={`Disconnect ${name}? Its sign-in will no longer open your AccessLobby account.`}>
          <input type="hidden" name="intent" value="disconnect-company" /><input type="hidden" name="company" value={slug} />
          <label htmlFor={`confirm-company-${slug}`} className="recorded-session-confirm">
            <input id={`confirm-company-${slug}`} type="checkbox" aria-describedby={`company-scope-${slug}`} name="confirmDisconnect" value="yes" required /> Stop {name} opening my account
          </label>
          <button className="button button-danger" type="submit">Disconnect</button>
        </ActionForm>
      </details>}
    </SurfaceCard>)}</div>
  </section>;
}
