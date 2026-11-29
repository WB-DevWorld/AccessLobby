# Container scan proposal — NOT RUN

This is a proposed follow-up to the existing `verify` job's five local image builds. It is not an enabled workflow or an image-scan result. Apply the bounded runtime-base correction independently; do not hold that correction for scanner rollout. Root owns workflow review and integration.

Use read-only `contents` permissions, no live credentials, no publication, no host route and no privileged mode. Scan the exact local image IDs built from the tested source, then separately scan any selected published digest before deployment. The current release-selection record keeps published `3ac2df7` images on HOLD and reports `8f63578` live; neither set has been image-scanned here.

The reviewed Trivy tag `v0.76.2` resolves to signed commit `3f6334d223b52188324af3b9923b4249cd206652`. Its `go.mod` requires Go 1.27.0. Use an existing qualified compiler with `GOTOOLCHAIN=local`; an absent/older compiler blocks this proposed job. Do not download or execute a scanner binary locally. The source build below avoids a new unsigned binary installer. The reviewed action/installer path only verifies a downloaded checksum, so it is not selected here. The upstream [2026 supply-chain advisory](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23) is a tooling-selection consideration, not a finding that this project used a compromised scanner.

Append these steps after `Container builds`, with the job's ordinary source checkout retained. The checkout pin is the official `actions/checkout` v4 commit observed through GitHub's ref API; the scanner source is separately pinned. Record the compiler version and the resulting scanner SHA256. Do not use `latest`, restore an executable scanner cache, skip DB updates or suppress unfixed findings.

```yaml
# Job-level: permissions: {contents: read}; timeout-minutes: 30
- name: Fetch the exact reviewed scanner source
  uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
  with:
    repository: aquasecurity/trivy
    ref: 3f6334d223b52188324af3b9923b4249cd206652 # v0.76.2
    path: .audit-tool/trivy
    persist-credentials: false
- name: Build the scanner from pinned source without toolchain auto-download
  shell: bash
  env:
    GOTOOLCHAIN: local
  run: |
    set -euo pipefail
    test "$(git -C .audit-tool/trivy rev-parse HEAD)" = 3f6334d223b52188324af3b9923b4249cd206652
    go version
    cd .audit-tool/trivy
    go mod download
    go mod verify
    go build -trimpath -o "$RUNNER_TEMP/accesslobby-trivy" ./cmd/trivy
    sha256sum "$RUNNER_TEMP/accesslobby-trivy"
- name: Scan exact local image IDs and retain sanitized package/advisory output
  shell: bash
  run: |
    set -euo pipefail
    umask 077
    mkdir -p artifacts/dependency-images "$RUNNER_TEMP/accesslobby-image-audit"
    scanner="$RUNNER_TEMP/accesslobby-trivy"
    status=0
    for role in api web iam iam-gateway reference-consumer; do
      image="accesslobby-$role:ci"
      image_id="$(docker image inspect --format '{{.Id}}' "$image")"
      [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]
      printf '%s\t%s\n' "$role" "$image_id" >> artifacts/dependency-images/images.tsv
      raw="$RUNNER_TEMP/accesslobby-image-audit/$role.json"
      if ! "$scanner" image --image-src docker --scanners vuln --pkg-types os,library \
        --list-all-pkgs --include-dev-deps --timeout 5m --format json --output "$raw" "$image_id" \
        > "$RUNNER_TEMP/accesslobby-image-audit/$role.stdout" \
        2> "$RUNNER_TEMP/accesslobby-image-audit/$role.stderr"; then
        echo "Image scan unavailable or failed for $role"
        exit 1
      fi
      jq -e '.Metadata.OS.Family != null and (.Results | length > 0)' "$raw" >/dev/null
      if [[ "$role" = iam ]]; then
        jq -e 'any(.Results[]?; .Type == "jar" and (.Packages | length > 0))' "$raw" >/dev/null
      elif [[ "$role" != iam-gateway ]]; then
        jq -e 'any(.Results[]?; .Type == "node-pkg" and (.Packages | length > 0))' "$raw" >/dev/null
      fi
      jq '{ArtifactType, Metadata: {OS: .Metadata.OS, ImageID: .Metadata.ImageID, RepoDigests: .Metadata.RepoDigests},
        Results: [.Results[]? | {Class, Type,
          Packages: [.Packages[]? | {Name, Version}],
          Vulnerabilities: [.Vulnerabilities[]? | {VulnerabilityID, PkgName, InstalledVersion,
            FixedVersion, Severity, PrimaryURL, Status}]}]}' "$raw" \
        > "artifacts/dependency-images/$role.json"
      if jq -e 'any(.Results[]?.Vulnerabilities[]?; .Severity == "HIGH" or .Severity == "CRITICAL")' "$raw" >/dev/null; then
        status=1
      fi
    done
    # Also retain the tool's ordinary version/DB metadata, without environment/config output.
    "$scanner" --version > artifacts/dependency-images/scanner-version.txt
    sha256sum pnpm-lock.yaml > artifacts/dependency-images/lock.sha256
    git rev-parse HEAD > artifacts/dependency-images/source.txt
    exit "$status"
```

Upload only `artifacts/dependency-images/` in an `if: always()` step using the project's reviewed artifact action. Do not upload the raw scanner metadata, stdout/stderr or temporary tree. The JSON projection deliberately omits image environment/configuration, filesystem content and secret findings. The job fails if OS or expected Java/Node package coverage is missing, registry/DB download fails, the report is invalid, or any high/critical finding remains, including unfixed findings. A scanner/configuration failure is not zero vulnerabilities.

Before enabling, verify the exact pinned CLI flags and output schema in a disposable CI run, record database timestamps and review any high/critical result with its feature applicability and fixed version. This proposal has not been executed. It does not qualify Keycloak Java dependencies, Alpine/UBI OS packages, PHP, PostgreSQL, native image modules, selected deployed images or a production target.

Primary references: [pinned Trivy source](https://github.com/aquasecurity/trivy/tree/3f6334d223b52188324af3b9923b4249cd206652), [container-image scope](https://trivy.dev/docs/latest/target/container_image/), [GitHub action source inspected](https://github.com/aquasecurity/trivy-action/tree/ed142fd0673e97e23eac54620cfb913e5ce36c25), [setup source inspected](https://github.com/aquasecurity/setup-trivy/blob/3fb12ec12f41e471780db15c232d5dd185dcb514/action.yaml).
