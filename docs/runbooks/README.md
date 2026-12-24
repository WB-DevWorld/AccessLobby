# Runbooks

These are the working procedures for operating AccessLobby. Before using any of them, read [AGENTS.md](../../AGENTS.md) and the [project memory](../handoff/README.md). A runbook explains how to do a job. It does not give you permission to do it, and it is not evidence that the job was done.

## What is live today

Check the [implementation status](../handoff/IMPLEMENTATION_STATUS.md) for the dated position. When this index was written (11 December 2026):

- **Staging** runs for controlled use only. Automatic installation on staging is switched off.
- **Production** is not released. Recovery, consumer and operator acceptance are still open.
- **WordPress, PWA mobile and peer adoption** are still being qualified. See the status file before repeating any accepted test.

## Which runbook to use

| Job | Runbook |
| --- | --- |
| Day-to-day administration of people, apps and access | [Daily operator guide](accesslobby-operator-daily-guide.md), [operator console](operator-console.md) |
| Complete or decline an account deletion request | [Account deletion](account-deletion.md) |
| Recover an account whose email address is lost | [Account recovery](account-recovery.md) |
| Test finding and opening a second app with real people | [Second app study](second-app-study.md) |
| Grants, launch links and audit tools | [Round four](operator-round-4.md), extended by [round five](operator-round-5.md). Earlier controls: [round two](operator-round-2.md) (activation) and [round three](operator-round-3.md) (suspension) |
| Activate one reviewed application privately | [Reviewed activation runner](reviewed-activation-runner.md) |
| Give a server-side app its own client secret | [Client secret](confidential-client-secret.md) |
| Release, pause and resume | [Release checkpoint](release-checkpoint.md) |
| Deliver a published build to staging | [Staging delivery workflow](staging-delivery-workflow.md), [automatic staging promotion](staging-auto-promotion.md). For a narrow API/web-only change, see [the operator rollout](operator-staging-rollout-2026-11-25.md) |
| Go live on accesslobby.com (new staging, then production) | [Go-live runbook](go-live-accesslobby-com.md), with the manual `Promote audited production application` workflow |
| Prepare or rebuild a host | [Deployment](deployment.md), [Dokploy staging preparation](dokploy-staging.md) |
| Back up, restore and roll back | [Recovery](recovery.md), [production backup and monitoring jobs](production-operations.md), [off-host object inspection](offhost-object-inspection.md), [provider key diagnostic](provider-current-key-diagnostic.md) |
| See what uses a server's disk, and the rules for cleaning it | [Storage lifecycle](storage-lifecycle.md) |
| Monitoring | [Native login monitoring](native-login-monitoring-qualification.md), [API request budgets](request-budgets.md) |
| Large companies | [Connect a company's staff directory](staff-import.md), [let a company's staff use their own sign-in](company-sign-in.md) |
| Authentication engine (IAM) | [IAM security upgrade](iam-security-upgrade.md), [private IAM console](private-iam-console.md), [certificate materialization](private-iam-certificate-materialization.md), [privileged MFA](privileged-mfa.md), [targeted recovery email](targeted-recovery-email.md) |
| Connect a client application | [Consumer onboarding](../consumer-onboarding.md), [register POII](register-poii.md), [move Matlao to the new staging](move-matlao-to-new-staging.md), [app onboarding acceptance](app-onboarding-staging-acceptance.md), [reference consumer](reference-consumer-staging.md), [Enben Notes test app](enben-notes-staging.md), [external consent preview](external-consent-preview.md) (inactive) |
| WordPress sites | [Consolidated WordPress staging](wordpress-consolidation-staging.md), [estate inventory](wordpress-estate-inventory.md), [Cloudflare qualification](wordpress-cloudflare-qualification.md), [verified Join diagnosis](wordpress-verified-join-qualification.md) |
| Installable app (PWA) | [Owner device check](pwa-owner-check.md), [installed acceptance](pwa-staging-acceptance.md), [evidence template](pwa-staging-evidence-template.md) |
| Signed-in staging test plan | [Bulk staging acceptance matrix](bulk-staging-acceptance.md) |

## Older procedures

Dated cutovers, one-off handoffs and agent prompts that have been completed or replaced are kept in [docs/history/runbooks](../history/runbooks/). They are evidence of what happened. Do not follow them as current instructions.

## Public repository

This repository is public. Keep credentials, host addresses, personal mailboxes, customer records and other private operational details out of runbooks and evidence. Record a safe reference to the private record instead. In some older evidence, WordPress user IDs, order numbers and user counts are replaced with labels (for example T1 or N) for this reason.
