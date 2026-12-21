# How to find the right source for a task

[Shared memory](README.md) · [Current evidence](IMPLEMENTATION_STATUS.md) · [Decisions](DECISIONS_LOG.md)

Use the [root policy](../../AGENTS.md) and [mandatory instructions for the next AI agent](README.md#mandatory-instructions-for-the-next-ai-agent) for every handoff. This is a lookup table to use after [SESSION START](README.md#session-start). The [tracker](IMPLEMENTATION_STATUS.md#next-action) selects the first unresolved task.

| Task | Read before editing |
| --- | --- |
| Any product change | Constitution, contract, the route you will touch in `apps/api/src/controllers/`, and the matching store. |
| Sign-in or session | `apps/web/lib/oidc.ts`, `apps/web/app/auth/`, `apps/api/src/auth.ts`, `apps/api/src/identity.ts`, ADR 003 and ADR 019. |
| Organizations | `apps/api/src/organizations.ts`, ADR 006, the contract section that keeps `/v1/me` stable. |
| Admin or activation | ADR 015–017, `apps/api/src/operators.ts`, `activation-jobs.ts`, `activation-worker.ts`. ADR 031 and `platform-roles.ts`: owners and administrators grant roles from the console with step-up; the CLI bootstraps the first owner. The IAM gateway enforces the saved sign-up choice through `GET /v1/public/registration`; `apply-registration.ts` is an optional second lock. |
| WordPress | `integrations/wordpress/README.md` and [the plugin contract](../../integrations/wordpress/docs/contract-v0.1.md). Issue 59. Do not start from draft PR 60. |
| PWA | `docs/standards/PWA.md`, `apps/web/lib/pwa-worker.ts`. Issue 52. |
| IAM packages | `infra/keycloak/runtime/README.md`, `infra/keycloak/source-build/pins.json`, `expected-packages.tsv`, `packages.lock.json`. |
| Staging | `docs/runbooks/staging-delivery-workflow.md`, `.github/workflows/promote-staging.yml`, `infra/operations/promote_staging.py`. |
| UI copy or layout | `.cursor/rules/frontend.mdc`, `docs/ui/00-UI-IMPLEMENTATION-README.md`. |

## What to pass on

Follow [SESSION END](README.md#session-end). For a fresh conversation, include the mandatory block or a revision-specific link, the branch and full tested SHA, exact file paths, commands and results, untested areas, the outstanding decision or blocker, and one executable next step with its success condition. State whether the update is local, published on a branch or merged. Preserve concurrent work. Route private material through the approved operator channel.
