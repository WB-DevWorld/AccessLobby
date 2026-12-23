#!/usr/bin/env bash
# Put the exact reviewed image scanner in place for container_image_audit.py, outside
# the candidate worktree. A binary restored from the Actions cache is used only when its
# SHA-256 is the one pinned in infra/toolchains/image-scanner.sha256 (DEL-003). Anything
# else, or no cached binary, is rebuilt from the reviewed commit, as every run did before.
# Hosted CI only; audit_go_toolchain.py must have installed the compiler first.
set -euo pipefail
umask 077
test "$GITHUB_ACTIONS" = true
test "$CI" = true
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$RUNNER_OS" = Linux
commit=3f6334d223b52188324af3b9923b4249cd206652
pin="$(cat "$GITHUB_WORKSPACE/infra/toolchains/image-scanner.sha256")"
[[ "$pin" =~ ^[0-9a-f]{64}$ ]]
cache="$RUNNER_TEMP/accesslobby-image-scanner-cache"
tool="$RUNNER_TEMP/accesslobby-image-audit-tool"
test ! -e "$tool"
mkdir -m 700 "$tool" "$tool/bin"
matches() { [ -f "$1" ] && [ ! -L "$1" ] && [ "$(sha256sum < "$1")" = "$pin  -" ]; }

# The audit checks this source and the binary's build record on every run.
export GOTOOLCHAIN=local GOWORK=off GOENV=off
cd "$tool"
go_bin="$ACCESSLOBBY_AUDIT_GO"
python3 "$GITHUB_WORKSPACE/infra/scripts/audit_go_toolchain.py" --verify
export GOCACHE="$tool/go-cache" GOMODCACHE="$tool/go-modules" GOPATH="$tool/go-path"
export GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_GLOBAL=/dev/null
git init --quiet "$tool/source"
git -C "$tool/source" remote add origin https://github.com/aquasecurity/trivy.git
git -C "$tool/source" -c credential.helper= fetch --quiet --depth 1 origin "$commit"
git -C "$tool/source" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$tool/source" rev-parse HEAD)" = "$commit"
cd "$tool/source"
# CGO is off, as in Trivy's own releases, so the runner's C compiler cannot change the bytes.
run_go() {
  env -i PATH="$PATH" LANG=C.UTF-8 CGO_ENABLED=0 GOTOOLCHAIN=local GOWORK=off GOENV=off GOROOT="$GOROOT" GOCACHE="$GOCACHE" GOMODCACHE="$GOMODCACHE" GOPATH="$GOPATH" GOPROXY="$GOPROXY" GOSUMDB="$GOSUMDB" "$go_bin" "$@"
}

if matches "$cache/trivy" && install -m 700 "$cache/trivy" "$tool/bin/trivy" && matches "$tool/bin/trivy"; then
  echo "image-scanner: reused the pinned build"
else
  if [ -e "$cache/trivy" ]; then
    echo "::warning title=Image scanner rebuilt::The cached scanner is not the pinned one and was not used."
  fi
  rm -rf -- "$cache" "$tool/bin/trivy"
  run_go mod download
  run_go mod verify
  run_go build -mod=readonly -trimpath -buildvcs=true -ldflags '-X github.com/aquasecurity/trivy/pkg/version/app.ver=0.76.2' -o "$tool/bin/trivy" ./cmd/trivy
  if matches "$tool/bin/trivy"; then
    mkdir -m 700 "$cache"
    install -m 700 "$tool/bin/trivy" "$cache/trivy"
    echo "rebuilt=true" >> "$GITHUB_OUTPUT"
    echo "image-scanner: built the pinned binary"
  else
    # As trustworthy as before the pin: same reviewed commit, compiler and module checksums. Never cached.
    echo "::warning title=Scanner pin is out of date::The build from the reviewed commit is $(sha256sum < "$tool/bin/trivy" | cut -c1-64). Review it, then update infra/toolchains/image-scanner.sha256."
  fi
fi
run_go version -m "$tool/bin/trivy" > "$tool/build-info.txt"
git diff --quiet HEAD --
test -z "$(git ls-files --others --exclude-standard)"
