# Standards assessment

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Known issues](ISSUES_AND_KNOWN_LIMITATIONS.md) · [Testing strategy](TESTING_STRATEGY.md) · [Security notes](../security.md)

A self-assessment by the project on 24 December 2026, from the source at `a83a82f` and its records. **AccessLobby holds no certificate and claims no conformity with any standard here.** No outside assessor has looked at it. "Status" is our own reading, clause-by-clause audits were not done, and the paid ISO texts were not consulted.

Status: **Strong** means built and tested. **Partly** means important pieces exist. **Early** means little beyond intention.

## Summary

| Standard | Why it applies | Status | Priority of the gaps |
| --- | --- | --- | --- |
| OWASP Top 10:2025 | A public sign-in service is a target | Partly, strong in most categories | High |
| OWASP ASVS 5.0.0 | A checklist for exactly this kind of product | Not measured line by line | High |
| Data protection law | Personal data in every feature | Partly | High |
| WCAG 2.2 AA | Everybody must be able to sign in | Partly | High |
| Secure development, DevSecOps | Many changes a day, partly by AI agents | Strong | Medium |
| ISO/IEC 27001:2022 | Companies will ask for it | Early as a management system | Medium |
| ISO/IEC 25010:2023 | A complete view of quality | Partly | Medium |
| ISO/IEC/IEEE 12207:2026 | Life cycle from idea to retirement | Partly | Low |
| Twelve-Factor App | Containers in several environments | Strong | Low |
| Infrastructure as code | Rebuilding must be possible | Partly | Medium |
| GitHub practices | The repository is public | Strong | Medium |
| Semantic Versioning, Conventional Commits | Others depend on our contracts and kit | Partly; not adopted | Low |
| SOLID, DRY, KISS, separation of concerns | Maintenance | Partly | Medium |

## Security

### OWASP Top 10:2025

| Category | Evidence | Gap or next step |
| --- | --- | --- |
| A01 Broken access control | Every route rechecks the person, app and role in the database; hundreds of refusal tests; peers keep their own permissions | An independent test |
| A02 Security misconfiguration | Realm settings are applied and read back at each install; topology tests; security headers with a nonce policy | Compare live settings with the source regularly |
| A03 Software supply chain failures | Everything pinned by version or digest, images scanned, Dependabot, exceptions with an owner and end date ([DEP-002](DECISIONS_LOG.md#dep-002)) | No signed images or published parts list (SBOM) |
| A04 Cryptographic failures | TLS outside, standard token signing, sealed cookies, encrypted backups | Write down how each key is replaced |
| A05 Injection | Parameterised SQL, server-rendered React, strict content policy, CodeQL | Keep |
| A06 Insecure design | Decision records with risks, private workers, limits, second operator | A written threat model for the whole system |
| A07 Authentication failures | Keycloak, password rules, attempt limits, two-step, passkeys, one-time renewal tokens | More people using a second step |
| A08 Software or data integrity failures | Merge queue, release identity, add-only history and migrations | Verify image signatures at install, once they exist |
| A09 Logging and alerting failures | Audit history, alarm pages, prompt outside monitoring ([ALR-002](decisions/ALR-002.md)) | Alerts for missing backups and a lost database copy |
| A10 Mishandling of exceptional conditions | Outages are told apart from refusals and tested; failure rehearsals | Walk the last rare states (EA-008) |

### OWASP ASVS 5.0.0

- **Why.** It is the detailed list behind the Top 10, with chapters on authentication, sessions, tokens and OAuth.
- **Status.** Many requirements are met by design, but nobody has recorded them one by one. **UNKNOWN** as a level.
- **Improve.** Fill in level 1, then level 2, with a test or file as evidence for each line. Give the open lines to an outside reviewer. **Priority: high.**

### Secure development and DevSecOps

- **Evidence.** Checks on every pull request and on the merged result, CodeQL, secret scanning with push protection, private weakness reports, dependency updates with a waiting time, automatic staging installs with a backup first, rules for outside pull requests ([SEC-005](decisions/SEC-005.md)).
- **Gaps.** No required review by a second person. CodeQL is not a required check. **Priority: medium.**

### ISO/IEC 27001:2022

- **Why.** It describes how an organization manages information security, not only software. Large customers ask for it.
- **Evidence.** Useful pieces: access roles, change control, supplier updates, backup, incident notes.
- **Gaps.** No defined scope, risk owner, asset list, supplier register, training or internal audit. **RECOMMENDED:** begin with a one-page scope and a risk register, and certify only when a customer needs it. **Priority: medium.**

## Privacy

Which laws apply depends on where people and the company are. That is a legal question, and the [legal drafts](../legal/README.md) wait for a lawyer.

| Principle | Evidence | Gap |
| --- | --- | --- |
| Tell people | [Privacy notice](../legal/privacy-notice.md) draft, `/privacy`, `/trust` | Legal review and open points marked in the draft |
| Collect little | A person's name and address stay with the sign-in service. The identity database holds addresses only for invitations, organization contacts and staff import. App totals never show who | Keep |
| Give control | Download, deletion request, disconnect, choose which organization an app sees | Changing name or email is not self-service |
| Limit time | Sign-in events 90 days, session history 30 days | A limit for administrative history and server logs |
| Share only with consent | 12 adopted rules for outside companies, built and switched off ([PRV-001](decisions/PRV-001.md)) | Trial and legal check |
| Be ready for a breach | [Incident steps](OPERATIONS_GUIDE.md#incident-response) | One rehearsal, and the legal deadlines |

**Priority: high**, because the first real users are here.

## Quality

### WCAG 2.2 AA

- **Why.** Sign-in is the door to every other app. WCAG 2.2 is also ISO/IEC 40500:2025.
- **Evidence.** Automated axe rules, keyboard focus, 320 pixels, doubled text, contrast and dark theme are tested in CI, and every visible change answers [ten questions](../ui/EXPERIENCE-AUDIT.md).
- **Gaps.** No screen reader pass and no real phone pass (EA-003). Automated checks find only part of the barriers. English only (EA-010). **Priority: high.** No conformity is claimed until people have tested it.

### ISO/IEC 25010:2023, by theme

| Theme | Our reading | Main gap |
| --- | --- | --- |
| Does what is needed | Partly: broad, but much of it untried by people | Signed-in checks and the user study |
| Fast enough | Partly: good on a local copy | A test on real servers |
| Works with others | Strong: standard sign-in, versioned contract, kit, plugin | A shared test set for connected apps |
| Easy to use | Partly: quality gate and audit | Real people |
| Reliable | Partly: short stops at installs; three-server version ready, not in use | The switch, after its own tests |
| Secure | See above | Independent test |
| Easy to change | Partly: many tests; one very large controller | Split `main.ts` |
| Easy to move or scale | Partly: containers and Compose | A rebuild from nothing, timed |
| Safe to depend on | Early: connected apps rely on it for entry | Agree with each app how it behaves during an outage |

## Process

- **ISO/IEC/IEEE 12207:2026.** Needs, design, building, testing, release and maintenance each leave a record here. Missing: a written way to retire a feature or environment. **Priority: low.**
- **Twelve-Factor App.** One codebase, declared dependencies, settings in the environment, disposable containers, logs to the output, admin commands in the same image. Difference: request limits and alarms are kept in memory per process ([ADR 038](../adr/038-three-server-production.md)). **Priority: low.**
- **Infrastructure as code.** Compose files, realm settings, gateway and the three-server setup are in Git and tested. Hosting, DNS, firewall and monitoring settings are partly set by hand and described in runbooks. **Priority: medium.**
- **GitHub practices.** Protected main, merge queue, templates, code owners, Dependabot, security policy. Missing: a licence decision by the owner, and old issues to close. **Priority: medium.**
- **Semantic Versioning.** Contracts carry versions such as `accesslobby.memberships.v0.3`, and a new state means a new version. The WordPress plugin uses semantic versions. The API and website are identified by commit, which suits a service with one installed version. The Node.js and Python kits stay at `0.1.0` until they are published. **Priority: low.**
- **Conventional Commits.** Not used: titles are plain sentences about the result. Its gain is automatic change logs, and nobody needs one yet. **RECOMMENDED:** decide again when the kit is published.
- **Design principles.** Rules sit in one store per subject, and permissions are separate from identity. Against that, `main.ts` has more than 1,800 lines, and several shared lists are edited by every feature. Fix those two before adding abstractions. **Priority: medium.**

## What to do first

1. A signed-in check by people, a screen reader and a phone (WCAG, 25010).
2. The legal review and the open points in the privacy notice.
3. ASVS level 1 filled in with evidence, then an outside security test.
4. Alerts for missing backups, and targets for data loss and downtime.
5. Signed images with a parts list.

## Editions used

Checked on 24 December 2026: [OWASP Top 10:2025](https://owasp.org/Top10/2025/), [ASVS 5.0.0](https://github.com/OWASP/ASVS), [WCAG 2.2](https://www.w3.org/TR/WCAG22/) and its [ISO approval](https://www.w3.org/WAI/news/2025-10-21/wcag22-iso), [ISO/IEC 25010:2023](https://www.iso.org/standard/78176.html), [ISO/IEC/IEEE 12207:2026](https://www.iso.org/standard/90219.html), [ISO/IEC 27001:2022 with its 2024 amendment](https://www.iso.org/standard/88435.html). Review this page every quarter, before any customer or auditor relies on it, and when an edition changes.
