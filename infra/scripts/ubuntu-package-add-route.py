#!/usr/bin/env python3
"""One checksum-enforced remote ADD through the observed default Docker route."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import signal
import subprocess
import tempfile
import time
import uuid

SOURCE = "00f143a5683b5d70073ef3c2b0badd87951b82b1"
TREE = "ac7887ce27b74dcfedb0af86b768874c6a002708"
SOURCE_BLOB = "2444b9502c6e1da3e5ad9df8f78f70622bc12094"
URL = "https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/i/icu/libicu78_78.2-2ubuntu1_amd64.deb"
EXPECTED = "c8b97930f9e365d6d00978144b468ac8397ef07d2fb2c453869f05fc3a98c4ca"
PRIOR_REPORT = "9a98a92a3b85c1c071316c3fc3f000086913872998b204e07709aa570974af3c"
FAILED = {
    "212a2d2e355cec068c4c4f041281aa42b663d3defcb647b11974f362712159fc": "iam_job_shared_failure",
    "77ecadb27cdb16b44d02ef8fbdfc0630c37ecae0b95a750418aa5e25f534b662": "private_theme_shared_failure",
    "d3af065b1a979140769859a3464a3dc0f167dee16085068f13a63e12b1e6ab0d": "private_job_shared_failure",
}
LABEL = "accesslobby.package-transport-probe"


def need(ok):
    if not ok:
        raise ValueError("docker_add_probe_refused")


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def command(arguments, timeout=15):
    # Keep the approved runner/Docker environment, but never export argv/logs.
    process = subprocess.Popen(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, start_new_session=True)
    selector, output = selectors.DefaultSelector(), bytearray()
    selector.register(process.stdout, selectors.EVENT_READ)
    deadline, failure = time.monotonic() + timeout, None
    try:
        while selector.get_map():
            if time.monotonic() >= deadline:
                failure = "command_deadline"
                break
            for key, _ in selector.select(0.1):
                block = os.read(key.fd, 65536)
                if not block:
                    selector.unregister(key.fd)
                else:
                    output.extend(block)
                    if len(output) > 262144:
                        failure = "command_output_limit"
                        break
            if failure:
                break
        if not failure:
            process.wait(timeout=max(0.01, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        failure = "command_deadline"
    finally:
        if process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=5)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=5)
        selector.close()
        process.stdout.close()
    return process.returncode, bytes(output[:262144]), failure


def proxy_presence():
    environment = {name: bool(os.environ.get(name) or os.environ.get(name.lower()))
                   for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")}
    code, raw, failure = command(["docker", "info", "--format",
        '{"http":{{json .HTTPProxy}},"https":{{json .HTTPSProxy}},"noProxy":{{json .NoProxy}}}'])
    need(code == 0 and failure is None)
    values = json.loads(raw)
    need(set(values) == {"http", "https", "noProxy"} and all(isinstance(v, str) for v in values.values()))
    return {"runnerEnvironmentPresent": environment,
            "dockerDaemonConfigured": {key: bool(value) for key, value in values.items()},
            "actualProxyUseEstablished": False, "proxyUrlsOrCredentialsExported": False}


def facts(raw):
    text = raw.decode("utf-8", errors="replace")
    matches = re.findall(r"digest mismatch sha256:([0-9a-f]{64}): sha256:([0-9a-f]{64})", text)
    observed = sorted({actual for actual, expected in matches if expected == EXPECTED})
    need(len(observed) <= 1)
    digest = observed[0] if observed else None
    statuses = sorted({int(value) for value in re.findall(r"unexpected status(?: code)?(?:[^\n]{0,160}):?\s([1-5][0-9]{2})\b", text)})
    return {
        "defaultDockerDriverObserved": bool(re.search(r'building with "default" instance using docker driver', text)),
        "checksumRefusalObserved": digest is not None,
        "reportedWrongBodySha256": digest,
        "matchesPriorFailureBody": FAILED.get(digest, "none"),
        "httpStatusesFromBuildKit": statuses[:4],
        "tlsRejectionMentioned": bool(re.search(r"certificate signed by unknown authority|certificate verify failed|certificate has expired", text, re.I)),
        "gatewayOrProxyErrorMentioned": bool(re.search(r"bad gateway|proxyconnect|service unavailable|gateway timeout", text, re.I)),
        "networkDeadlineMentioned": bool(re.search(r"context deadline exceeded|TLS handshake timeout|i/o timeout", text, re.I)),
        "responseBodyTypeEstablished": False,
        "rawLogsOrResponseBodyExported": False,
    }


def cleanup_images(marker):
    code, raw, failure = command(["docker", "image", "ls", "--no-trunc", "--filter",
                                 "label=" + LABEL + "=" + marker, "--format", "{{.ID}}"])
    need(code == 0 and failure is None)
    identities = sorted(set(raw.decode().splitlines()))
    need(len(identities) <= 1 and all(re.fullmatch(r"sha256:[0-9a-f]{64}", item) for item in identities))
    for identity in identities:
        code, raw, failure = command(["docker", "image", "inspect", "--format",
                                     '{{index .Config.Labels "' + LABEL + '"}}', identity])
        need(code == 0 and failure is None and raw.decode().strip() == marker)
        code, _, failure = command(["docker", "image", "rm", "--force", identity])
        need(code == 0 and failure is None)
    code, raw, failure = command(["docker", "image", "ls", "--no-trunc", "--filter",
                                 "label=" + LABEL + "=" + marker, "--format", "{{.ID}}"])
    need(code == 0 and failure is None and not raw.strip())


def main():
    os.umask(0o077)
    source = Path("infra/keycloak/Dockerfile").read_bytes()
    need(hashlib.sha1(b"blob " + str(len(source)).encode() + bytes([0]) + source).hexdigest() == SOURCE_BLOB)
    need(source.decode().count("--checksum=sha256:" + EXPECTED + " " + URL + " ") == 1)
    report = {"contract": "accesslobby.official-package-docker-add-diagnostic.v1",
              "source": SOURCE, "sourceTree": TREE, "sourceDockerfileBlob": SOURCE_BLOB,
              "priorDirectProbeReportSha256": PRIOR_REPORT, "priorDirectRouteEquivalenceEstablished": False,
              "startedAt": now(), "packageUrl": URL, "expectedSha256": EXPECTED,
              "isolatedRemoteAddAttempts": 0, "underlyingHttpRequestCountKnown": False, "fullReleaseBuildRun": False,
              "packageExecutedOrUnpacked": False, "buildQualified": False,
              "releaseSelected": False, "liveChanges": False, "passed": False}
    marker = uuid.uuid4().hex
    build_started, cleaned = False, False
    try:
        report["proxyPresence"] = proxy_presence()
        with tempfile.TemporaryDirectory(prefix="al-package-add-") as directory:
            work = Path(directory)
            dockerfile = work / "Dockerfile"
            dockerfile.write_text("FROM scratch\nADD --chmod=0644 --checksum=sha256:" + EXPECTED + " " + URL + " /observed-package.deb\n")
            report["isolatedRemoteAddAttempts"] = 1
            build_started = True
            code, raw, failure = command(["docker", "build", "--platform", "linux/amd64", "--no-cache",
                                         "--progress=plain", "--label", LABEL + "=" + marker,
                                         "-f", str(dockerfile), str(work)], timeout=120)
            report["buildExitCode"] = code if 0 <= code <= 255 else None
            report["commandFailure"] = failure
            report.update(facts(raw))
            report["checksummedAddSucceeded"] = code == 0 and failure is None and report["defaultDockerDriverObserved"]
    except Exception:
        report["error"] = "docker_add_diagnostic_refused"
    finally:
        try:
            if build_started:
                cleanup_images(marker)
            cleaned = True
        except Exception:
            report["cleanupError"] = "owned_image_cleanup_unconfirmed"
        report["ownedImageCleanupVerified"] = cleaned
        report["runnerBuildCacheMayRetainVerifiedPackage"] = build_started
        report["passed"] = report.get("checksummedAddSucceeded") is True and cleaned
        report["completedAt"] = now()
        output = Path("artifacts/ubuntu-package-add-route")
        output.mkdir(parents=True, exist_ok=True)
        encoded = json.dumps(report, sort_keys=True, separators=(",", ":"), allow_nan=False)
        (output / "report.json").write_text(encoded + "\n")
        print(encoded)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        raise SystemExit("official_package_docker_add_diagnostic_failed") from None
