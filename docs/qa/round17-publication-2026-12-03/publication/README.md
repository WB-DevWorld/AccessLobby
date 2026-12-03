# Round17 actual-main publication qualification

The source and exact published images are qualified within the public CI scope below. No artifact is selected for installation by this packet. Host installation, installed compatibility, operational readiness and production readiness remain false.

The runtime main commit is `9f15350436f20d09552cb75c5af2c4fb034db0ef`. Its tree and the reviewed head `5395602a8df7a08db6aa0c213e2c607e02197fd2` both resolve to `f29787014945cee62ea5f5462b4b0efbe7349e57`. The verifier reads these Git objects directly; the evidence checkout is not substituted for the runtime source.

## Evidence retained and checked

The [release manifest](../../../releases/round17-published-images-2026-12-03.json) contains all five unabbreviated published references, runtime references, platform-manifest digests and config digests, six archive descriptors and every member hash. [The deterministic proof](publication-verification.json) records the derived checks. Original report bytes and exact downloaded ZIPs are retained beside it.

The source-filtered GitHub API reads for commit `9f15350436f20d09552cb75c5af2c4fb034db0ef` used `event=push` for the three source workflows and `event=workflow_run` for the two publishers. The connector's run summaries do not repeat `head_sha`; their query context is explicitly retained in the manifest. The downloaded artifacts' metadata independently repeats that exact `head_sha` and source run. The raw responses are in [observed-github-metadata.json](observed-github-metadata.json).

| Workflow | Run | Observed jobs | Result |
|---|---|---:|---|
| Actual-main CI | [47009273165](https://github.com/WB-DevWorld/AccessLobby/actions/runs/47009273165) | 3 | PASS |
| Actual-main WordPress connector | [47009272906](https://github.com/WB-DevWorld/AccessLobby/actions/runs/47009272906) | 10 | PASS |
| Actual-main Keycloak theme | [47009272983](https://github.com/WB-DevWorld/AccessLobby/actions/runs/47009272983) | 1 | PASS |
| Application publisher and published audit | [47012466462](https://github.com/WB-DevWorld/AccessLobby/actions/runs/47012466462) | 2 | PASS |
| Separate IAM publisher | [47010321420](https://github.com/WB-DevWorld/AccessLobby/actions/runs/47010321420) | 1 | PASS |

These are workflow/job status observations. This packet does not claim independent acceptance of every native, WordPress, theme or runtime archive produced by those runs. `allNativeArchivesIndependentlyAccepted` remains false.

| Downloaded archive | Artifact ID | Bytes | Exact SHA256 |
|---|---:|---:|---|
| Published-image audit | 15676320000 | 13868 | `03f43dae12cddb0770005be21f3331bfefa7aa0a6a6b2c920a57d4347849b9be` |
| Owned CI deployment inspection | 15675178256 | 1573 | `1117bd817b723fd263ee119ddca22ee510f127e645121f178f6b8ff2eb872fd3` |
| Separate IAM publication manifest | 15675135605 | 665 | `5fa4dfcf03678a19465052a677aed87ebf0e1bdb37b9b29e484bdcbd96b16f6f` |
| IAM source-build proof | 15674251426 | 211059 | `2cfdfa4402f1ba6b166d4da84a9cbc98e2121d53ab3653128e37e63f35ab855e` |
| IAM builder-input metadata | 15674665064 | 13924 | `075a232394a8a1fa5bb79e7e1fb044b765e1641ff4400d13d6fa22681d29b39d` |
| Actual-main local-image audit | 15673912765 | 12535 | `aba7b302097a3e6e701f8230e872b1fe6bade89017b00cb31adcc01be2cd0f47` |

Every archive's downloaded byte length and SHA256 match its GitHub artifact metadata. Every ZIP member is rehashed offline; the seven separately retained original reports/properties files must exactly equal their ZIP members. The source-build ZIP preserves all 21 members, including 20 independently rehashed in-toto subjects and their provenance statement.

## Published-image and owned inspection results

Both the local-image and published-image audits bind the same 16 source-input SHA256 values to the exact main Git blobs. Their per-role package inventories and vulnerability results agree. Their scanner identity and vulnerability-database digests agree; the original database timestamps remain available in the reports and derived proof.

| Role | OS packages | Language packages | Unknown versions | HIGH / CRITICAL | Other recorded findings | Probe runtime |
|---|---:|---:|---:|---:|---|---|
| API | 19 | 114 | 0 | 0 / 0 | 1 MEDIUM | Node 24.22.3 |
| Web | 19 | 19 | 0 | 0 / 0 | 1 MEDIUM | Node 24.22.3 |
| IAM | 117 | 515 | 0 | 0 / 0 | 49 MEDIUM, 6 LOW | Separate JVM 21.0.13.1+2-LTS |
| IAM gateway | 21 | 0 | 0 | 0 / 0 | 1 MEDIUM | nginx 1.31.10 |
| Reference consumer | 19 | 2 | 0 | 0 / 0 | 1 MEDIUM | Node 24.22.3 |

The five full published index references join single `linux/amd64` runtime manifests and config digests. The published audit observes child-manifest image IDs; the inert inspection observes index IDs with the resolved child manifest. The verifier checks that distinction and both joins. API and web explicitly expose the source label; the remaining three roles report no source-label observation, and this absence is preserved.

The original inspection reports all seven acceptance/refusal controls true: overall pass, positive comparison, durable drift refusal, runtime identity drift refusal, wrong-platform refusal, wrong-role refusal and preserved-scope unqualified behavior. Its cleanup reports five inert CI containers and five new image references removed, private inputs removed, and no cleanup failure. The published audit separately reports its owned images and raw temporary data removed. These are the original GitHub-hosted CI observations; this qualification lane performed no host cleanup or new runtime operation.

The original positive inspection and outer report explicitly leave application behavior, configuration-byte readback, durable live state, host rollout and production readiness false. The verifier preserves every such gate, including non-atomic observations and operator-supplied fixture provenance. A candidate fixture comparison does not qualify the live host's durable state.

## Separate IAM source and publisher scope

The IAM publication member binds source `9f15350436f20d09552cb75c5af2c4fb034db0ef`, tree `f29787014945cee62ea5f5462b4b0efbe7349e57`, the exact main Dockerfile and publisher-workflow SHA256 values, separate publisher `47010321420`, and upstream theme run `47009272983`. Its digest joins the IAM role in the published audit. The published audit's IAM manifest-member SHA256 and IAM archive SHA256 both match the independently downloaded separate manifest.

The retained source-build proof reports Keycloak `26.8.2-accesslobby.guava1` from upstream `e514445f9dcdabc5bdcf67cab56c1e49655de067`. All 20 provenance subjects, nine zero-exit command logs, dependency-tree hashes, effective-POM hashes, original upstream POM and original extension bytes are checked. Source/Maven/Guava/test-only failureaccess pins agree with the exact main source-build pins. The patched runtime tree contains Guava `33.7.2-jre`; failureaccess `1.0.3` remains a deployment test dependency with a reported packaged count of zero.

The provenance identifies the actual separate publisher context, source revision, builder image, executed driver and boundary-check hashes, proof target, and six source-stage named-context inputs. The separate acquisition report inventories 125 public input metadata descriptors and 118 package descriptors. This reader checks their metadata joins and source hashes. It does not reacquire upstream binaries or reconstruct the distribution; the distribution SHA256 is a reported build result, not a new distribution-byte read by this lane. Source-build runtime acceptance remains false. The isolated JVM proof is limited to core JVM/CA/crypto capability and does not accept the running engine, server TLS or SMTP.

The newest supplied protected-host report still names IAM `26.7.4` and host source `8f63578deb485a9457522f2b8ff0d4b89bb2c588`. This lane made no protected-host read. Fresh two-store backup, an isolated restore, explicit compatible artifact selection and installed workflow acceptance remain prerequisites before any IAM transition. Existing consumer callback, human MFA, mail, WordPress installation, mobile-device and production gates remain with their separate owners.

## Offline verification and refusal checks

Run from any checkout containing these evidence files and the exact source Git objects:

```sh
python docs/qa/round17-publication-2026-12-03/publication/verify_publication.py --root .
```

The importable entry point is `verify(repository_root: pathlib.Path) -> dict`. It performs no network or live-system operations and returns source identity, exact five-role references/graphs, nine check groups, explicit limits and false operational gates. It also verifies its own manifest descriptor and exact deterministic receipt. The optional `check_receipt=False` is used only when producing the receipt; callers accepting this packet use the default.

[refusal-probes.json](refusal-probes.json) records ten successful refusals using in-memory mutated file reads: wrong source, host/production/full-native acceptance escalation, installed-IAM compatibility escalation, wrong-role publication, wrong graph, missing source-proof inventory member, altered archive bytes and altered original report bytes. The unchanged canonical packet passes afterward. No canonical file, host or image was mutated by those probes.

Observation timestamps are in the release manifest. Root integration owns the shared clock and imports overlapping work only once. This packet authorizes no installation, account operation, backup, mail, requeue, WordPress change, monitoring send or production action.
