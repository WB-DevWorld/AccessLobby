#!/usr/bin/env bash
# Stop unless every CI, publish and install run on main has finished.
# Needs GH_TOKEN (actions: read) and GITHUB_REPOSITORY.
set -euo pipefail
for workflow in ci.yml publish-iam.yml publish.yml promote-staging.yml; do
  busy="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$workflow/runs?branch=main&per_page=20" \
    --jq '[.workflow_runs[] | select(.status != "completed")] | length')"
  if [ "$busy" != 0 ]; then
    echo "::error title=Not started::$workflow is still running on main. Try again when it has finished."
    exit 1
  fi
done
