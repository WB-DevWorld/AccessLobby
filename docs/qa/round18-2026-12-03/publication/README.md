# Round18 main and published-image qualification

Actual main `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`, reviewed head `a22c0ec73e43c9d6a4b97f2ff6b2a96dc71b1c67` and tree `06f7836cabe2eb8832e70e32125ebd8017f15cda` are bound by exact Git objects. The main commit has parents9f15350436f20d09552cb75c5af2c4fb034db0ef and reviewedheadA22. All14actual-main jobs, three main workflows, separate IAM publisher47111703365 and application publisher47114849568 completed SUCCESS. Actual main local-image audit, exact published-image audit and owned inspection are independently qualified within their CI scopes. No installation or production selection is made.

## Original archives

| Evidence | Artifact | Relative filename | Exact SHA256 |
|---|---:|---|---|
| published-audit | 15727045981 | archives/published-audit.zip | `ec3315d54a76eade835ae695299c64ade23bc637c6c0a5d51de6b71ec62c6d30` |
| deployment-inspection | 15725756210 | archives/deployment-inspection.zip | `894e5b402efe8346619713064c40367f2a2d2b901738951893a241cbc14113b3` |
| iam-manifest | 15723850198 | archives/iam-manifest.zip | `2047b1686b49a15f865110de1fe26df13fcffc297f297d81781f6e5b6a9999a2` |
| iam-source-build | 15723076988 | archives/iam-source-build.zip | `ff180c2ef1d4d108c44a4a4ad960aa7bcd4f06f566dcd327371d5fb4c11ed8de` |
| iam-inputs | 15721871643 | archives/iam-inputs.zip | `1acd6710fb8dd3ff0d0c279bd0acbe68d9dc3b446f7b8f7b8df33cc46e3321f2` |
| main-local-audit | 15724465912 | archives/main-local-image-audit.zip | `590f296a2f76f8e558307b4460cbcc5b6fefe8a8713f42de711179113e536c6a` |

All six archive byte counts/digests match original GitHub metadata. Every member is rehashed, seven original report/properties files exactly equal their ZIP members, and the source-build ZIP preserves all21members with20provenance subjects. observed-github-metadata.json retains the exact source-filtered response payloads and run/job/artifact joins. publication-manifest.json contains complete index/runtime/config graphs, all16source-input hashes, archive inventories and false operational gates.

## Full published references

- api: `ghcr.io/wb-devworld/accesslobby-api@sha256:d86753f74abfe2f3c969b15ce223765848aa37b792008ea761d684d9bf44f2b1`
- web: `ghcr.io/wb-devworld/accesslobby-web@sha256:d59c6119da17787b8f8f279beeee67a0f421a85f80412c2b75affbbb275602cf`
- iam: `ghcr.io/wb-devworld/accesslobby-iam@sha256:a380030732240e6f06790ccbb7140fbd6ca681be3b625aeb667963bd02ed70a6`
- iam-gateway: `ghcr.io/wb-devworld/accesslobby-iam-gateway@sha256:4e41476849be053c905208dc28072bf4790ef366c4c878fc8dc05cc7f5fa603b`
- reference-consumer: `ghcr.io/wb-devworld/accesslobby-reference-consumer@sha256:caa72bc5587b2a9156b9b6dd27a044847ceb2605693e9c1d2f2fbbb5907ad755`

Both actual-main and published-image audits cover all5roles with zero unknown versions and zero HIGH/CRITICAL findings. Current aggregate lower findings are59MEDIUM/6LOW: IAM55MEDIUM/6LOW and one MEDIUM for each other role. These dated observations are preserved, not relabeled from the earlier head. Their package/vulnerability inventories, reviewed scanner identity and database schema/digests/updates agree. Actual Node24.22.3, nginx1.31.10 and separate JVM21.0.13.1+2-LTS probes bind immutable image IDs with networknone/read-only; separate-JVM proof does not accept the live IAM engine, server TLS or SMTP.

The five published index references join exact single-linux/amd64 child manifests and config digests. The inert inspection observes index IDs plus resolved child manifests; API/web source labels match main and the other three unobserved labels remain null. All7comparison/refusal controls pass, including wrong-role/platform and durable/runtime drift refusal. Cleanup removes5owned CI containers,5newimage references and private inputs. Program behavior, configuration-byte/live durable readback, rollout, source selection, host and production acceptance remain false in original reports and derived proof.

The separate IAM26.8.2-accesslobby.guava1 manifest source/tree/Dockerfile/workflow/theme predecessor match exact main and its IAM reference joins the published audit. Twenty source-provenance subjects,9zero-exit command logs, source-stage named context/driver hashes,125input metadata descriptors and118package metadata descriptors verify. Binary upstream inputs are not reacquired and the reported distribution is not reconstructed. Latest supplied installed IAM26.7.4 is not requalified or changed. Fresh backup/isolated restore and deliberately qualified installed acceptance remain required before any transition.

## Offline replay

`verify_publication.verify(repository_path, evidence_path=None) -> dict` defaults evidence to its module directory. Run `PYTHONDONTWRITEBYTECODE=1 python verify_publication.py --root /path/to/repository --evidence /path/to/this/evidence`. The reader validates all9existing source/status/archive/image/inspection/IAM groups and its own receipt/file descriptor; it performs no network/live calls. publication-verification.json is the passing deterministic output. main-final-verification.json and verify_main_local.py preserve the separately passing actual-main check. canonical-copy-files.json lists the self-contained canonical subset with relative paths.

Firstf0 failures remain historical and their causes remain unknown. No unseen native archive closure, application/engine/host installation, human MFA, consumer callback, backup/restore, mail, WordPress estate, mobile device or production acceptance is inferred from this source/publication packet. Exact active worker intervals are listed; unattended waiting is excluded. No source, GitHub or host mutation or new broad suite was performed.
