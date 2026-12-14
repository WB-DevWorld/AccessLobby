# CodeQL first results: triage, 13 December 2026

**Scope.** This session cannot read the repository's Security tab or the code-scanning API (both refuse it). So the same analysis was run locally: CodeQL CLI 2.27.6, `security-extended` suites, `build-mode: none`, on main `50935c1`, for JavaScript/TypeScript (481 files), Python and GitHub Actions (14 workflows). These match `.github/workflows/codeql.yml`. The hosted alert list may differ slightly in tool version. Someone with Security tab access should compare the counts.

**Result: 74 findings and no confirmed vulnerability in the running services.** Most are in test, fixture and CI scripts. One class is worth fixing: unpinned third-party actions in the publishing workflows.

| Area | Findings | Verdict |
| --- | --- | --- |
| `js/user-controlled-bypass` in `apps/web/app/auth/{login,callback}/route.ts` and `apps/api/src/invitation-links.ts` (14) | The query `intent` and `returnTo` choose a flow, and an invitation's `decision` is the person's own choice. Authority comes from the sealed flow cookie and `state`, the allowlisted return paths and the API's own checks. | False positive (design) |
| `js/remote-property-injection` `apps/api/src/audit-tools.ts:42` | The key is checked against a fixed allowlist (`keys.includes`) on a plain-prototype object first. | False positive |
| `js/xss-through-dom` `apps/web/components/action-form.tsx:102` | Field labels and messages are rendered as React text, which escapes them; the link is `#<element id>`. | False positive |
| `actions/untrusted-checkout/medium` in `publish.yml` and `publish-iam.yml` (4) | `workflow_run` checks out `head_sha`, but only for a successful CI **push** to `main` from this repository. | Mitigated |
| `actions/unpinned-tag` in `publish.yml` and `publish-iam.yml` (14) | Third-party actions (`docker/*` and others) are pinned by tag in jobs that hold `packages: write`. A moved tag would run new code with the right to publish images. | **Real hardening item:** pin these to full commit SHAs |
| JS test, fixture and CI scripts (20: HTTP to file, file to HTTP, temp files, regex anchors, `execFile` from the environment and others) | Disposable fixtures and CI tools. `execFile` takes no shell. | Test-only; no action |
| Python (20: `http://` in tests, permissive modes, clear-text storage, partial SSRF in a WordPress test proxy) | The modes are deliberate: a non-secret config at 0644, a private file created at 0600, a world-writable directory as a negative fixture. The rest are tests and fixtures. | Test-only or deliberate; no action |

**Recommendation on the merge gate.** On pull requests the `CodeQL` check reports only *new* alerts in changed code ("No new alerts in code changed by this pull request" on PR 190). Make that `CodeQL` check required once someone with Security tab access has dismissed the existing alerts with the verdicts above. It then blocks only newly introduced findings and does not fail every PR on old test-script findings. Pin the publishing workflows' third-party actions first or at the same time. The required-check setting is part of branch protection, so it is the owner's.
