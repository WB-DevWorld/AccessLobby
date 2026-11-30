#!/usr/bin/env python3
"""Observe pinned official package responses; never save or use package bytes."""
import datetime as dt
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import signal
import ssl

SOURCE = "00f143a5683b5d70073ef3c2b0badd87951b82b1"
TREE = "ac7887ce27b74dcfedb0af86b768874c6a002708"
SOURCE_BLOB = "2444b9502c6e1da3e5ad9df8f78f70622bc12094"
ORIGIN = "https://snapshot.ubuntu.com"
ROOT = "/ubuntu/20261128T000000Z/pool/main/"
MAX_BYTES = 16 * 1024 * 1024
TARGETS = (
    ("builder_icu78", "i/icu/libicu78_78.2-2ubuntu1_amd64.deb", "c8b97930f9e365d6d00978144b468ac8397ef07d2fb2c453869f05fc3a98c4ca"),
    ("runtime_libtinfo6", "n/ncurses/libtinfo6_6.4+20240113-1ubuntu2.2_amd64.deb", "b67a6df2bdab61d273eabebd208bb6a3fb12618a390a067e1ee305a409ff03d9"),
    ("runtime_mawk", "m/mawk/mawk_1.3.4.20240123-1build1_amd64.deb", "dc7f7f4dad4b48f6012ea65de3198d8376604afef39f06d65ec6167740e203c9"),
    ("runtime_mount", "u/util-linux/mount_2.39.3-9ubuntu6.6_amd64.deb", "09e929ceb9fc5d11757f28429b3151601c44db4c96e0bc5ad46c501c8d56f4f9"),
)
FAILED_HASHES = {
    "212a2d2e355cec068c4c4f041281aa42b663d3defcb647b11974f362712159fc": "iam_job_shared_failure",
    "77ecadb27cdb16b44d02ef8fbdfc0630c37ecae0b95a750418aa5e25f534b662": "private_theme_shared_failure",
    "d3af065b1a979140769859a3464a3dc0f167dee16085068f13a63e12b1e6ab0d": "private_job_shared_failure",
}


def need(value):
    if not value:
        raise ValueError("transport_probe_refused")


def classify(prefix):
    lower = prefix.lower()
    deb = prefix.startswith(b"!<arch>\n")
    text = bool(prefix) and not deb and sum(c in (9, 10, 13) or 32 <= c <= 126 for c in prefix) >= len(prefix) * 0.9
    return {
        "bodyKind": "debian_ar_magic" if deb else "text" if text else "binary_or_empty",
        "html": text and any(s in lower for s in (b"<!doctype html", b"<html")),
        "rateLimited": text and any(s in lower for s in (b"too many requests", b"rate limit", b"429")),
        "gatewayOrUpstreamError": text and any(s in lower for s in (b"bad gateway", b"upstream", b"proxy error", b"service unavailable", b"gateway timeout")),
        "notFound": text and any(s in lower for s in (b"not found", b"nosuchkey", b"404")),
        "accessDenied": text and any(s in lower for s in (b"access denied", b"accessdenied", b"forbidden")),
        "challenge": text and any(s in lower for s in (b"captcha", b"challenge", b"just a moment")),
    }


def drain(response):
    digest, total, prefix = hashlib.sha256(), 0, bytearray()
    while True:
        block = response.read1(65536)
        if not block:
            break
        total += len(block)
        need(total <= MAX_BYTES)
        digest.update(block)
        if len(prefix) < 4096:
            prefix.extend(block[:4096 - len(prefix)])
    return {"receivedBytes": total, "observedSha256": digest.hexdigest(), **classify(bytes(prefix))}


def bounded_integer(value):
    return int(value) if isinstance(value, str) and value.isascii() and value.isdigit() and len(value) <= 10 else None


def probe(label, path, expected, profile):
    result = {"package": label, "profile": profile, "url": ORIGIN + ROOT + path,
              "expectedSha256": expected, "matchesExpectedHash": False, "responseComplete": False}
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    connection = http.client.HTTPSConnection("snapshot.ubuntu.com", 443, timeout=10, context=context)
    previous = signal.getsignal(signal.SIGALRM)
    def expired(_number, _frame):
        raise TimeoutError()
    signal.signal(signal.SIGALRM, expired)
    signal.alarm(20)
    try:
        headers = {"User-Agent": "accesslobby-public-package-diagnostic/1", "Connection": "close"}
        if profile == "no_cache":
            headers.update({"Cache-Control": "no-cache", "Pragma": "no-cache"})
        # Direct HTTPS only: no environment proxy/auth, cookies or redirects.
        connection.request("GET", ROOT + path, headers=headers)
        response = connection.getresponse()
        result["httpStatus"] = response.status
        kind = (response.getheader("Content-Type") or "").split(";", 1)[0].strip().lower()
        allowed = {"application/octet-stream", "application/vnd.debian.binary-package",
                   "text/html", "text/plain", "application/xml", "text/xml", "application/json"}
        result["contentType"] = kind if kind in allowed else "other_or_missing"
        result["declaredBytes"] = bounded_integer(response.getheader("Content-Length"))
        result["cacheAgeSeconds"] = bounded_integer(response.getheader("Age"))
        cache = (response.getheader("X-Cache") or "")[:512].upper()
        result["cacheHeader"] = next((label for token, label in (("HIT", "hit"), ("MISS", "miss"), ("ERROR", "error")) if re.search(r"\b" + token + r"\b", cache)), "not_reported")
        need(result["declaredBytes"] is None or result["declaredBytes"] <= MAX_BYTES)
        result.update(drain(response))
        result["responseComplete"] = True
        result["matchesExpectedHash"] = response.status == 200 and result["observedSha256"] == expected
        result["matchesFailedBuildBody"] = FAILED_HASHES.get(result["observedSha256"], "none")
    except ssl.SSLCertVerificationError:
        result["error"] = "tls_certificate_rejected"
    except TimeoutError:
        result["error"] = "request_deadline"
    except http.client.HTTPException:
        result["error"] = "http_transport_failure"
    except OSError:
        result["error"] = "transport_unavailable"
    except ValueError:
        result["error"] = "body_limit_or_guard_refusal"
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, previous)
        connection.close()
    return result


def main():
    os.umask(0o077)
    source = Path("infra/keycloak/Dockerfile").read_bytes()
    need(hashlib.sha1(b"blob " + str(len(source)).encode() + bytes([0]) + source).hexdigest() == SOURCE_BLOB)
    text = source.decode("utf-8")
    for _, path, expected in TARGETS:
        need(text.count("--checksum=sha256:" + expected + " " + ORIGIN + ROOT + path + " ") == 1)
    observations = [probe(*item, profile) for profile in ("ordinary", "no_cache") for item in TARGETS]
    matched = all(item["matchesExpectedHash"] for item in observations)
    report = {"contract": "accesslobby.official-package-transport-diagnostic.v1",
              "source": SOURCE, "sourceTree": TREE, "sourceDockerfileBlob": SOURCE_BLOB,
              "observedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
              "observations": observations, "allExpectedHashesMatched": matched,
              "diagnosticCompleted": True, "packageBytesSaved": False, "packageBytesUsed": False,
              "redirectsFollowed": False, "automaticRetries": 0,
              "buildQualified": False, "releaseSelected": False, "liveChanges": False}
    output = Path("artifacts/ubuntu-package-transport")
    output.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(report, sort_keys=True, separators=(",", ":"), allow_nan=False)
    (output / "report.json").write_text(encoded + "\n")
    print(encoded)
    return 0 if matched else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        raise SystemExit("official_package_transport_diagnostic_failed") from None
