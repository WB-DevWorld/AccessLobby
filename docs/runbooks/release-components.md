# Release components

Which components, and which versions, are inside a release. Each published release has five signed lists, one for each image: `api`, `web`, `iam`, `iam-gateway` and `reference-consumer`. Why and how they are made: [REL-005](../handoff/decisions/REL-005.md).

A release that a newer merge replaced before it could be installed gets no list, and staging skips it too. Releases published before this workflow reached main have no signed lists. Their scan reports on the `delivery/published-evidence` branch name the packages, unsigned.

## Look something up

You need the [GitHub command line tool](https://cli.github.com/) and `docker login ghcr.io` with an account that may read the images.

1. Find the image's digest: `images` in `release-identity.json`, in the folder of the release's commit on the `delivery/published-evidence` branch.
2. Check the signature and save the list:

   ```bash
   gh attestation verify "oci://ghcr.io/wb-devworld/accesslobby-api@sha256:<digest>" \
     --repo WB-DevWorld/AccessLobby --predicate-type https://cyclonedx.org/bom \
     --signer-workflow WB-DevWorld/AccessLobby/.github/workflows/release-components.yml \
     --source-ref refs/heads/main --format json \
     --jq '.[0].verificationResult.statement.predicate' > api.cdx.json
   ```

3. Search it:

   ```bash
   jq -r '.components[] | select(.name == "jose") | .purl' api.cdx.json
   ```

If step 2 fails, do not trust a list you got another way. Look at the release's **List and sign release components** run first.

## What a list does not say

- **Not whether a component has a known weakness.** The release scan answers that, on the day of the release ([dependency updates](dependency-updates.md)).
- **Not the code inside the website's own files.** The build merges browser libraries into them. `pnpm-lock.yaml` at the release's commit names those.
- **Not PostgreSQL.** It is an official image, named with its digest in `compose.dokploy.yaml`.

## When the run fails

The release is not affected. Read the refusal code in the failed step, then use **Re-run failed jobs**. The lists are kept for signing for 14 days.

| Code | Meaning |
| --- | --- |
| `scanner_failed` | The registry or the scanner's Java list could not be read. Try again |
| `component_list_of_another_image` | The list is not of the published digest. Do not sign it; find out why |
| `component_list_incomplete` | Something we know is inside is missing, or a component has no version |
| `component_list_size_invalid` | The list is empty, or larger than the 16 MB that GitHub signs |
