# Runbooks

These are the working procedures for operating AccessLobby. Before using any of them, read [AGENTS.md](../../AGENTS.md) and the [project memory](../handoff/README.md). A runbook explains how to do a job. It does not give you permission to do it, and it is not evidence that the job was done.

## What is live today

[STATUS.md](../handoff/STATUS.md) says what each environment runs. In short, on 24 December 2026:

- **Staging** installs main's newest published release by itself after every merge.
- **Production** is live and changes only by hand, after the owner says yes to that release.
- **A second production on three servers** is installed with test data and has no visitors.

## Which runbook to use

| Job | Runbook |
| --- | --- |
| Day-to-day administration of people, apps and access | [Daily operator guide](accesslobby-operator-daily-guide.md), [operator console](operator-console.md) |
| Complete or decline an account deletion request | [Account deletion](account-deletion.md) |
| Recover an account whose email address is lost | [Account recovery](account-recovery.md) |
| Open or explain joining two accounts of one person | [Account merge](account-merge.md) |
| Give a company a new owner when its owners are gone | [New owner for a company](company-owner-rescue.md) |
| Explain a frozen organization, or go back to a release without the freeze | [No second owner](second-owner-freeze.md) |
| Count, start or stop the daily clean-up of old records | [Finished records](finished-records.md) |
| Test finding and opening a second app with real people | [Second app study](second-app-study.md) |
| Grants, launch links and audit tools | [Round four](operator-round-4.md), extended by [round five](operator-round-5.md). Earlier controls: [round two](operator-round-2.md) (activation) and [round three](operator-round-3.md) (suspension) |
| Activate one reviewed application privately | [Reviewed activation runner](reviewed-activation-runner.md) |
| Give a server-side app its own client secret | [Client secret](confidential-client-secret.md) |
| Release, pause and resume | [Release checkpoint](release-checkpoint.md) |
| Deliver a published build to staging | [Staging delivery workflow](staging-delivery-workflow.md), [automatic staging promotion](staging-auto-promotion.md). For a narrow API/web-only change, see [the operator rollout](operator-staging-rollout-2026-11-25.md) |
| Go live on accesslobby.com (new staging, then production) | [Go-live runbook](go-live-accesslobby-com.md), with the manual `Promote audited production application` workflow |
| Run production on three servers, or show a page during an install | [Three-server production](three-server-production.md), [holding page](holding-page.md) |
| Launch day, support after it, and an outage | [Launch day and support](launch-and-support.md) (proposed, not rehearsed) |
| Update dependencies | [Dependency updates](dependency-updates.md) |
| See which components are in a release, with proof | [Release components](release-components.md) |
| Prepare or rebuild a host | [Deployment](deployment.md), [Dokploy staging preparation](dokploy-staging.md) |
| Back up, restore and roll back | [Recovery](recovery.md), [production backup and monitoring jobs](production-operations.md), [off-host object inspection](offhost-object-inspection.md), [provider key diagnostic](provider-current-key-diagnostic.md) |
| Keep a shared server from filling up, and recover after Docker stopped | [Storage and Docker on shared staging](storage-lifecycle.md) |
| Monitoring | [Public uptime, alerts and sign-in journey](public-uptime.md), [public status page](status-page.md), [Native login monitoring](native-login-monitoring-qualification.md), [API request budgets](request-budgets.md) |
| Speed | [Public page cache at Cloudflare](public-page-cache.md) (not switched on yet) |
| Large companies | [Connect a company's staff directory](staff-import.md), [let a company's staff use their own sign-in](company-sign-in.md) |
| Authentication engine (IAM) | [IAM security upgrade](iam-security-upgrade.md), [private IAM console](private-iam-console.md), [certificate materialization](private-iam-certificate-materialization.md), [privileged MFA](privileged-mfa.md), [targeted recovery email](targeted-recovery-email.md) |
| Connect a client application | [Consumer onboarding](../consumer-onboarding.md), [register POII](register-poii.md), [move Matlao to the new staging](move-matlao-to-new-staging.md), [app onboarding acceptance](app-onboarding-staging-acceptance.md), [reference consumer](reference-consumer-staging.md), [Enben Notes test app](enben-notes-staging.md), [external consent preview](external-consent-preview.md) (inactive) |
| Try sharing with an outside company | [Outside company trial](outside-company-trial.md) (switched off) |
| Limits on sign-in attempts, and an account that has to wait | [Sign-in limits](sign-in-limits.md) |
| Test whole journeys with real sign-ins, locally or on staging | [Signed-in journeys](signed-in-journeys.md) |
| Two-step sign-in and passkeys | [Optional sign-in methods](optional-sign-in-methods.md) |
| WordPress sites | [Consolidated WordPress staging](wordpress-consolidation-staging.md), [estate inventory](wordpress-estate-inventory.md), [Cloudflare qualification](wordpress-cloudflare-qualification.md), [verified Join diagnosis](wordpress-verified-join-qualification.md) |
| Installable app (PWA) | [Owner device check](pwa-owner-check.md), [installed acceptance](pwa-staging-acceptance.md), [evidence template](pwa-staging-evidence-template.md) |
| Signed-in staging test plan | [Bulk staging acceptance matrix](bulk-staging-acceptance.md) |

## Older procedures

Dated cutovers, one-off handoffs and agent prompts that have been completed or replaced are kept in [docs/history/runbooks](../history/runbooks/). They are evidence of what happened. Do not follow them as current instructions.

## Public repository

This repository is public. Keep credentials, host addresses, personal mailboxes, customer records and other private operational details out of runbooks and evidence. Record a safe reference to the private record instead. In some older evidence, WordPress user IDs, order numbers and user counts are replaced with labels (for example T1 or N) for this reason.
