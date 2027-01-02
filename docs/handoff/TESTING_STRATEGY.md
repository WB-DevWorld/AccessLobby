# Testing strategy

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Development guide](DEVELOPMENT_GUIDE.md) · [CI workflow](../../.github/workflows/ci.yml)

What each kind of test proves, what it cannot prove, and which to write for a change. How to run them is in the [development guide](DEVELOPMENT_GUIDE.md#build-typecheck-and-test).

## The layers

| Layer | Where | Proves | Does not prove |
| --- | --- | --- | --- |
| Types and lint | `pnpm typecheck`, `infra/lint` | The code fits together | That it does the right thing |
| API and website tests | `apps/*/test` | Rules, refusals, and races on a real PostgreSQL | What a person sees |
| Script and configuration tests | `infra/**/test_*.py` | Compose files, realm settings, release tools, documents | A real server |
| Browser journeys | `infra/scripts/*-smoke.mjs`, `*-browser.mjs` | Production builds in a real browser: pages, keyboard focus, axe accessibility rules, page weight | Whether people understand it |
| Sign-in journeys (`iam-smoke`) | `infra/scripts/iam-*.mjs` | Real Keycloak, email, two-step, app sessions, sign-out | Production's settings |
| Release compatibility | `production-migration-rehearsal.mjs`, `production-web-rollback.mjs` | The previous release runs on the new database, and going back works | Real data volumes |
| Failure rehearsal | `three_server_rehearsal.py` | Takeover, full stop, backup, restore and going back to a chosen minute on simulated servers | The provider's network and load balancer |
| Images | `container_image_audit.py`, publishing | No known serious flaw at build time | Flaws found tomorrow: updates and rescans do that |
| After an install | Release report, uptime, sign-in journey | The installed version answers, and a stored test account can sign in and out | Most signed-in pages |
| People | [Second app study](../runbooks/second-app-study.md), screen reader and phone passes | That it is understood | Not done yet: EA-002, EA-003 |

## Rules

1. **Test the refusal as well as the success.** Anything that touches identity, tokens or access needs a test that the wrong person, app, time or role is refused.
2. **Test the race.** If two people can act at once, or access can end while a request waits, test that. Many tests here hold a database lock on purpose for this.
3. **Use the real thing where it is cheap:** real PostgreSQL, real Keycloak, real browser. Fake only the outside world.
4. **Never weaken a check to pass.** Change the design, or show that the check is wrong.
5. **A flaky test is a finding.** Make it explain itself, prove the cause, then fix it.
6. **Every wait has a limit,** a few times the normal duration.
7. **Test the rule, not today's number** of migrations, pages or routes.
8. **After a failure, run only what failed** until it passes, then the whole suite once.
9. **Say what was not tested.** The pull request has a place for it.

## Which tests for which change

| Change | At least |
| --- | --- |
| A rule or route in the API | API test with success, refusal and race; contract document |
| A migration | Migration test; the release rehearsal must pass; no change to what the old release uses |
| A page or message | Website test, a browser journey, a look on phone and desktop, the quality gate in the pull request |
| Sign-in settings | Realm tests, `iam-smoke`, and a real sign-in on staging |
| Compose, network or worker | Topology tests, then the staging report |
| Documents | `test_project_memory.py` |

## Where proof is missing

- **Signed-in pages on staging:** the [walk](../runbooks/signed-in-journeys.md#the-staging-walk) opens eight of them and passed on 28 December. The others still need a look ([known issues](ISSUES_AND_KNOWN_LIMITATIONS.md)).
- **Load:** measured on a local copy only: 50 people at a time without a failure, 95% of pages within 500 ms with 10 at a time ([report](../qa/signed-in-load-2026-12-24/README.md)). Whole journeys with real sign-ins: 50 people at a time without a failure, also on a local copy, 28 December ([runbook](../runbooks/signed-in-journeys.md)). Not measured on real servers.
- **Test coverage in percent** is not measured, so no figure is claimed. The [CI workflow](../../.github/workflows/ci.yml) shows what runs.
- **An independent security test** has not been recorded in this repository.
