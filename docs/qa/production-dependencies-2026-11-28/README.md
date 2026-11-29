# Dependency and build security — 28 November 2026

**PARTIAL qualification.** Actual public-registry Node audits and signature verification pass. Source-declared runtime bases need the bounded correction below, and actual OS/Java/image scans remain **NOT RUN**. This is not a production-security approval.

The audited inputs are the dirty integrated `feat/production-readiness-batch1` candidate above `b4229cc1839a73b3cb36accff7e77a2d037c3bdf`. Lock SHA256: `f021e8ff67b1f6c7bf26ba4ea9e86b38299a18e2e951d94210121e86e68224ff`. [component-inventory.json](component-inventory.json) records exact source hashes, all 206 locked Node components, direct roots, complete production/development reachability and 35 Composer components. It is a source/lock inventory, not an image SBOM. Its Docker/workflow data is the snapshot **before** the proposed base patch; applying that patch needs a fresh exact-head build and image qualification.

## Actual registry results

All commands used explicit `https://registry.npmjs.org`, `/dev/null` user/global npm configuration, no added credentials, no ignore list and no registry-error suppression. Observed tools: Node 24.22.3 and pnpm 11.25.0. Existing CI/build pins pnpm 11.19.0; that exact-head CI remains a separate result. A first invocation rejected unsupported CLI flags before any audit and is not a pass.

| Command | UTC observation | Result |
|---|---|---|
| `pnpm audit --prod --json` | 19:57:48–19:57:53 | 168 entries; zero advisories at every severity |
| `pnpm audit --json` | 19:59:21–19:59:26 | 206 entries; zero advisories at every severity |
| `pnpm audit signatures --prod --json` | 20:01:06–20:01:18 | 168/168 verified; zero missing/invalid |
| `pnpm audit signatures --json` | 20:06:24–20:06:35 | 206/206 verified; zero missing/invalid |

[qualification.json](qualification.json) contains exact times, exit codes and evidence hashes. The four `node-*.json` files retain the successful tool results. Registry signatures tie package integrity to registry signing keys; they do not establish code behavior, upstream provenance or image contents. No Node dependency version change is warranted by these results.

## Principal components

| Component | Exact declared or locked version | Scope |
|---|---|---|
| API | Nest common/core/platform-express 12.6.0; jose 6.2.12; pg 8.16.3; reflect-metadata 0.2.2; rxjs 7.8.2 | 113 production closure entries |
| Portal | Next 16.4.6; React/ReactDOM 19.2.0; jose 6.2.12 | 57 production closure entries |
| Reference consumer | jose 6.2.12 | One production dependency; session/link storage remains a demonstration |
| Build/test | TypeScript 5.9.3; tsx 4.20.5; Playwright 1.63.0 | Exact direct and transitive entries in inventory |
| Node container/CI runtime | Node 24.19.0; pnpm 11.19.0 | Proposed target Node 24.22.3; no package-major change |
| IAM | `quay.io/keycloak/keycloak:26.7.4` | Java/JRE/UBI versions and image findings unobserved here |
| Public IAM gateway | `nginx:1.31.6-alpine-slim` | Proposed target 1.31.10; config and policy unchanged |
| Identity/IAM databases | `postgres:17.11` | Compose declaration; image contents unscanned |
| WordPress connector | firebase/php-jwt 7.2.2; PHP >=8.3 | Current Composer audit not run locally; PHP/Composer executables absent |
| HTTPS WordPress fixture | `php:8.4.28-fpm-bookworm` | Fixture only; does not establish estate runtime |

The API final Docker stage copies the installed **build workspace** `node_modules` store and API tree. Consequently a production-only dependency audit is insufficient to describe everything shipped in that image. The full-lock audit/signature checks above cover the source lock, while the actual installed image package set still needs inspection. The portal copies Next's traced standalone output; the reference consumer performs a production-only install. These source facts do not identify exact Alpine/UBI package versions.

## Bounded runtime corrections

The Node project's [October security release](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases) and [24.22.1 notes](https://nodejs.org/en/blog/release/v24.22.1) report high-severity DNS/TLS/Brotli fixes after the declared 24.19.0 runtime. The [November announcement](https://nodejs.org/en/blog/vulnerability/november-2026-security-releases) and [24.22.3 notes](https://nodejs.org/en/blog/release/v24.22.3) add high-severity HTTP/2/TLS fixes. The advisory IDs are preserved in `qualification.json`; use **Node 24.22.3** on the same 24 LTS line. Several server-side conditions require HTTP/2 or TLS features absent from the shown HTTP1 application listener; no deployed exploitability is claimed or waived.

The [NGINX advisory list](https://nginx.org/en/security_advisories.html) places 1.31.6 in affected ranges, for example `CVE-2026-93479` (1.31.2–1.31.6), `CVE-2026-123634` (0.6.18–1.31.8) and `CVE-2026-132779` (1.21.4–1.31.9). The proposed same-series target is **1.31.10**, published 23 November. The public gateway currently serves HTTP1 without TLS, HTTP/2/3, `alias` or an asynchronous `resolver` directive. Feature applicability varies; no exploitation or severity classification of the deployed configuration is inferred from a version match.

The official image indexes were read directly: [Node](https://github.com/docker-library/official-images/blob/master/library/node) lists `24.22.3-alpine` using recipe commit `1274f3ee37d4d0e59d308ea25b83d9e21e4db862` / `24/alpine3.24`; [NGINX](https://github.com/docker-library/official-images/blob/master/library/nginx) lists `1.31.10-alpine-slim` using recipe commit `d6e8ee84e5fa87b7279a3a25b0b6de7d55c24f3e` / `mainline/alpine-slim`. **Recipe commits are not image digests.** Resolved bases and final image IDs/digests must be captured by the actual build.

[proposed-runtime-bases.patch](proposed-runtime-bases.patch) changes four Dockerfiles and six Node pins across four workflows. It passed `git apply --check` against the integrated root at 20:08:03 UTC; it was not applied by this lane. Root owns application/review, source-bound builds, affected native/container/browser checks and release selection. No live image or selected pin changed here.

## Remaining gates

- Build the corrected exact candidate and record final immutable image digests and resolved base identities; do not reuse an earlier green head as evidence for changed bases.
- Run actual image OS/native/library scans, including Keycloak JAR/JRE and API build-store contents. [The bounded scan proposal](container-scan-proposal.md) is pinned/source-built and **NOT RUN**; do not delay the runtime correction for speculative tooling deployment.
- Re-run the current Composer audit in its supported CI job. PHP/WordPress estate, PostgreSQL images, private companion image and actual target configuration remain separate scopes.
- Keep source/published/live distinctions: the selection record publishes `3ac2df7` API/web/consumer digests on **HOLD** for a successor and reports `8f63578` live. This dirty candidate has no newly selected artifact. No Java, OS, image, live or production approval follows from zero npm advisories.

No scanner binary was installed or executed locally; no credentials, provider/session values, key/store bytes or private host paths are retained in these files.
