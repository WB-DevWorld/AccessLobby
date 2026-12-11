# Workspace guide

Path: `C:\Users\Jane\Desktop\Learning 2026\Cursor\AccessLobby-ui-cursor`

This is the only AccessLobby checkout. Use this file to find material. Before editing product code, also read `AGENTS.md`, `PROJECT-CONSTITUTION.md`, `SOURCE-OF-TRUTH.md`, `CURRENT-WORK.md`, and `docs/integration-contract-v0.1.md`.

`CURRENT-WORK.md` is the execution ledger. This guide does not change product status. Production remains **NO_GO** until that ledger says otherwise.

## Do not open

`C:\Users\Jane\Desktop\Learning 2026\AccessLobby`

That folder was excluded from the 10 December 2026 cleanup. Do not read, list, move, or edit it.

## Git

The git database lives in this folder. The checked-out branch is `feat/private-staging-qualification`.

`local-archive/` is gitignored. Do not commit source packs, conversations, credentials, or generated realm configuration.

These branches still exist in git. Their separate working folders were removed:

| Branch | Note |
|---|---|
| `main` | Local `main` is behind `origin/main`. |
| `feat/wordpress-estate-qualification` | Five local commits are ahead of the remote. Uncommitted ledger text is under `local-archive/uncommitted/estate-qualification/`. |
| `feat/wordpress-connector` | Uncommitted test edit is under `local-archive/uncommitted/wordpress-connector/`. |
| `feat/readiness-round15-20261202` | Commit is in this repository. |
| `feat/readiness-round16-20261202` | Commit is in this repository. |
| `fix/wordpress-home-url-fingerprint` | Commit is in this repository. |
| `fix/wordpress-self-service-role-caps` | Commit is in this repository. |
| `ui-cursor-local` | Tracks `origin/feat/ui-cursor-refinement`. |

## Product tree

| Path | Use it for |
|---|---|
| `README.md` | Product summary and local start. |
| `AGENTS.md` | Editing, evidence, and pull-request rules. |
| `PROJECT-CONSTITUTION.md` | Identity and authorization boundaries. |
| `SOURCE-OF-TRUTH.md` | Accepted decisions and which documents govern. |
| `OWNERSHIP.md` | Who owns identity, IAM, and peer authorization. |
| `CURRENT-WORK.md` | Dated execution ledger. Read the top first. |
| `LIVE-ENVIRONMENT-FACTS.md` | Observed runtime facts. |
| `CONTRIBUTING.md` | Contributor expectations. |
| `apps/api/` | NestJS API, migrations, and API tests. |
| `apps/web/` | Next.js product UI. Frontend rules are in `.cursor/rules/frontend.mdc`. |
| `examples/reference-consumer/` | Reference consumer of the identity contract. |
| `integrations/wordpress/` | WordPress SSO plugin and its tests. |
| `infra/compose.local.yaml` | Local stack. |
| `infra/compose.production.yaml` | Prepared production compose. It is not proof of a deployment. |
| `infra/keycloak/` | Realm theme and IAM configuration templates. |
| `infra/operations/` | Backup and monitor unit files. |
| `infra/scripts/` | Local render and operator scripts. |
| `docs/integration-contract-v0.1.md` | Consumer contract. |
| `docs/consumer-onboarding.md` | How a peer registers a client. |
| `docs/adr/` | Architecture decisions. |
| `docs/runbooks/` | Operator procedures. |
| `docs/standards/` | Implementation standards, including PWA. |
| `docs/ui/` | UI contracts. |
| `docs/qa/` | Dated qualification evidence. |
| `docs/production-readiness/` | Readiness maps and Cursor handoffs. |
| `docs/releases/` | Release pins. |
| `docs/cursor-handoff/README.md` | Fresh-session handoff. Read it before changing product state. It does not replace this guide or `CURRENT-WORK.md`. |
| `docs/ACCESSLOBBY-CURRENT-STATE-AUDIT.md` | September 2026 current-state audit. Historical unless a later ledger entry says otherwise. |
| `docs/ACCESSLOBBY-MVP-RECONCILIATION.md` | MVP reconciliation. |
| `docs/ACCESSLOBBY-BROADER-ROADMAP-STATUS.md` | Broader roadmap status. |
| `.cursor/rules/identity.mdc` | Always-on identity rule. |
| `.env.example` | Local environment template. Real `.env` files stay uncommitted. |

Root `compose.dokploy.yaml`, `compose.consumer.dokploy.yaml`, and `compose.enben-staging.dokploy.yaml` are deployment compose files. They are not evidence that those hosts are running this checkout.

## Private archive

Start at `local-archive/README.md`. Nothing under `local-archive/` belongs in a commit.

| Path | Use it for |
|---|---|
| `local-archive/work-hub/00_START_HERE.md` | 26 November 2026 reconciled hub. Its own reading order is inside that file. |
| `local-archive/work-hub/02_SOURCE_MAP.csv` | Checksums and origins for hub files. |
| `local-archive/work-hub/repositories/AccessLobby/` | Frozen hub checkout on `integrated-baseline`. It is not the live tree. |
| `local-archive/zips/` | Source pack, WordPress handoff, and the three work-hub zip archives. Their checksums differ. |
| `local-archive/incoming/downloads/` | Reports and notes moved from Downloads before the later export set. |
| `local-archive/sources/decisions/` | Accepted UI decision, identity principles, and the identity-and-access contract draft. |
| `local-archive/sources/discussions/` | SSO review and the long extracts `AccessLobby 1a.md` and `AccessLobby 2a.md`. |
| `local-archive/sources/history/` | Two MVP history files with identical bytes: `05-AccessLobby-MVP-Development-History-Main-1.txt` and `AccessLobby MVP Development History Main 1.txt`. |
| `local-archive/sources/chameleon/` | Workspace copy of `Defining Chameleon UI Philosophy Everywhere.md`. |
| `local-archive/sources/exports/` | Later Downloads exports. Keep each subject's `.md` and `.json`. |
| `local-archive/sources/operations/` | `AccessLobby Dokploy Servers Access.txt`. |
| `local-archive/uncommitted/estate-qualification/` | Uncommitted estate-qualification ledger and its patch. |
| `local-archive/uncommitted/wordpress-connector/` | Uncommitted `fixture-checks.php` and the `integration.php` patch. |
| `local-archive/uncommitted/cursor-main-scripts/` | Temporary shell scripts from the removed `main` checkout. |

### Files in `local-archive/incoming/downloads/`

- `AccessLobby Chats from Nov 30 - Dec 5 12_10pm.md`
- `AccessLobby MVP Development History Main 2.txt`
- `AccessLobby Staging Deployment.md` — older note. It is not the December export pair below.
- `AccessLobby_72_Active_Hours_Production_Readiness_Starter_Prompt.md`
- `AccessLobby_72_Hour_Plan_Progress_and_Roadmap_2026-12-03.md`
- `AccessLobby_Deployment_and_Chameleon_Experience_Assessment_2026-12-05.md`
- `AccessLobby_Round16_12_Area_Report_2026-12-02.md`

### Export pairs in `local-archive/sources/exports/`

Each row has a Markdown file and a JSON file with the same stem.

| Subject | Files |
|---|---|
| Access Lobby Reconstruction | `.md` and `.json` |
| AccessLobby Deep Dive | `.md` and `.json` |
| AccessLobby Development Roadmap | `.md` and `.json` |
| AccessLobby Ecosystem Overview | `.md` and `.json` |
| AccessLobby Ecosystem Search | `.md` and `.json` |
| AccessLobby MVP Deployment | `.md` and `.json` |
| AccessLobby MVP Steps | `.md` and `.json` |
| AccessLobby Nextcloud Integration | `.md` and `.json` |
| AccessLobby Plan Prompt | `.md` and `.json` |
| AccessLobby Purpose Overview | `.md` and `.json` |
| AccessLobby Readiness Report | `.md` and `.json` |
| AccessLobby SSO Assessment | `.md` and `.json` |
| AccessLobby SSO Model | `.md` and `.json` |
| AccessLobby SSO Review | `.md` and `.json` |
| AccessLobby Staging Deployment | `.md`, `(1).md`, and `.json`. The two Markdown files differ. |
| AccessLobby status audit | `.md` and `.json` |
| AccessLobby UI Images | `.md` and `.json` |
| Create Access Lobby Prompt | `.md` and `.json` |
| Explain AccessLobby Status | `.md` and `.json` |
| Implement AccessLobby PWA | `.md` and `.json` |
| Improve AccessLobby UI | `.md` and `.json` |
| Reconcile AccessLobby Status | `.md` and `.json` |

The older `AcessLobby MVP Steps.txt` is the byte copy already stored at `local-archive/work-hub/sources/originals/downloads/AcessLobby MVP Steps.txt`. It is not a third format of the Markdown/JSON pair.

### Still absent

`07-AccessLobby-Staging-Deployment.md` was not in Downloads and was not found outside the excluded folder. A sanitized stand-in is in the work hub under `history/wordpress-cursor-handoff-2026-11-23/`. Sanitized copies of the MVP history files also remain in `local-archive/work-hub/sources/sanitized/`; the unsanitized pair is in `local-archive/sources/history/`.

## Elsewhere on this machine

| Location | What it is |
|---|---|
| `C:\Users\Jane\Downloads\Defining Chameleon UI Philosophy Everywhere.md` | Original Chameleon philosophy file. The workspace copy is under `local-archive/sources/chameleon/`. |
| `C:\Users\Jane\Desktop\Learning 2026\Cursor\Chameleon UI-UX Files` | Cross-project Chameleon collection. It stayed there. |
| `C:\Users\Jane\Desktop\Learning 2026\Cursor\matlao-contentdomains` | Separate product. Its AccessLobby client and email-verification note stay there. |
| Claude and Codex knowledge bases | AccessLobby dossier pages stay inside those collections. |
| Desktop `AccessLobby.lnk` | Shortcut that launches the installed browser app. |

Do not treat a private archive, a chat export, or an old checkout as the live source. The live source is this folder's checked-out branch.
