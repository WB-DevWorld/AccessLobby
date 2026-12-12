"""Bind the private staging or production approval to its actual release and target."""
import hashlib

from inspect_deployment import SHA, parse, reference
from ops_core import OpsError, read_private, run_tool

MAX_ATTESTATION = 64 * 1024


def verify_qualification(policy, source, images, target="staging"):
    evidence = read_private(policy["recoveryEvidence"], limit=8 * 1024 * 1024)
    raw = read_private(policy["compatibilityEvidence"], limit=MAX_ATTESTATION)
    if (hashlib.sha256(evidence).hexdigest() != policy["recoveryEvidenceSha256"]
            or hashlib.sha256(raw).hexdigest() != policy["compatibilityEvidenceSha256"]):
        raise OpsError("qualification_evidence_changed")

    approval = parse(raw)
    if not isinstance(approval, dict):
        raise OpsError("invalid_staging_qualification")
    baseline = policy["qualifiedSource"]
    if not (isinstance(baseline, str) and SHA.fullmatch(baseline)):
        raise OpsError("invalid_qualified_source")
    tree = run_tool(["git", "rev-parse", baseline + "^{tree}"], timeout=30).decode().strip()
    expected = {
        "contract": "accesslobby." + target + "-qualification.v1",
        "target": target,
        "composeId": policy["composeId"],
        "environmentId": policy["environmentId"],
        "configurationFingerprint": policy["configurationFingerprint"],
        "source": baseline,
        "tree": tree,
        "retainedPins": policy["preserve"],
        "recoveryEvidenceSha256": policy["recoveryEvidenceSha256"],
    }
    if any(approval.get(key) != value for key, value in expected.items()) or approval.get("accepted") is not True:
        raise OpsError("staging_qualification_mismatch")

    selected = approval["applicationImages"]
    roles = ("api", "web")
    if not isinstance(selected, dict) or set(selected) != set(roles):
        raise OpsError("invalid_qualified_images")
    for role in roles:
        reference(role, selected[role])
    if source == baseline and any(selected[role] != images[role]["reference"] for role in roles):
        raise OpsError("staging_qualification_images_changed")
