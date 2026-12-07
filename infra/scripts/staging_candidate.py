#!/usr/bin/env python3
"""Verify same-repository publisher provenance before a staging runner is selected."""
import argparse
import hashlib
import re
from pathlib import Path

import published_container_image_audit as publication

scanner = publication.scanner


def verify(identity, run, source, tree, run_id, attempt):
    source, tree = publication.source_sha(source), publication.source_sha(tree)
    proof = publication.run_metadata(
        run, name="Publish immutable images", path=".github/workflows/publish.yml",
        event="workflow_run", source=source, attempt=attempt,
    )
    scanner.require(proof["runId"] == run_id, "publisher_run_mismatch")
    signer = identity["publication"]["appPublisher"]
    scanner.require(
        identity["contract"] == "accesslobby.published-release-identity.v1"
        and identity["sourceSha"] == source and identity["sourceTree"] == tree
        and identity["auditPassed"] is True and identity["promotionAuthorized"] is False
        and identity["liveIamSelected"] is False
        and publication.positive(signer["runId"]) == run_id
        and publication.positive(signer["attempt"]) == attempt
        and re.fullmatch(r"[a-f0-9]{64}", identity["auditReportSha256"]),
        "release_identity_mismatch",
    )
    images = identity["images"]
    scanner.require(type(images) is list and len(images) == len(scanner.ROLES)
                    and {image["role"] for image in images} == set(scanner.ROLES),
                    "release_roles_invalid")
    for image in images:
        prefix = publication.REPOSITORIES[image["role"]] + "@"
        reference = image["reference"]
        scanner.require(isinstance(reference, str) and reference.startswith(prefix)
                        and type(image["manifest"]) is dict, "release_image_invalid")
        published_digest = publication.digest(reference[len(prefix):])
        manifest = image["manifest"]
        scanner.require(manifest.get("platform") == "linux/amd64"
                        and manifest.get("kind") in ("single-manifest", "single-runtime-platform-index"),
                        "release_platform_invalid")
        config = publication.digest(manifest.get("configDigest"))
        runtime = (published_digest if manifest["kind"] == "single-manifest"
                   else publication.digest(manifest.get("platformManifestDigest")))
        scanner.require(publication.digest(image["imageId"]) in (config, runtime), "runtime_digest_mismatch")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--identity", type=Path, required=True)
    parser.add_argument("--publisher", type=Path, required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--tree", required=True)
    parser.add_argument("--run-id", required=True, type=int)
    parser.add_argument("--attempt", required=True, type=int)
    args = parser.parse_args()
    try:
        scanner.require(scanner.regular(args.identity).st_size <= 64 * 1024, "identity_too_large")
        raw = args.identity.read_bytes()
        verify(scanner.parse_json(raw), scanner.read_json(args.publisher), args.source, args.tree,
               publication.positive(args.run_id), publication.positive(args.attempt))
    except (OSError, TypeError, KeyError, AttributeError, scanner.Refusal):
        raise SystemExit("staging_publisher_identity_refused") from None
    print(hashlib.sha256(raw).hexdigest())


if __name__ == "__main__":
    main()
