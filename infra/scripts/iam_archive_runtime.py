"""Closed-schema validation of the owned archive JRE's actual RuntimeFence output.

This module executes nothing. The caller must bind stdout to an independently
verified immutable image and successful process exit. Passing here proves only
the declared separate-JVM component checks, never the running IAM server.
"""

from __future__ import annotations

import json


MAX_RUNTIME_FENCE_JSON_BYTES = 4096
REFUSAL_CODE = "iam_archive_runtime_invalid"

# Every retained value is public, fixed and checked against actual probe output.
_STRINGS = {
    "contract": "accesslobby.owned-jre-core.v1",
    "runtime": "21.0.13.1+2-LTS",
    "vendor": "Eclipse Adoptium",
    "charset": "UTF-8",
    "defaultCaSha256": "868c92b50f99bcb97b1b84b87850a69623264972b3e18e868646a894535980a5",
    "scope": "separate local component JVM; no server TLS, SMTP or running Keycloak acceptance",
}
_TRUE_FIELDS = (
    "passed", "distrustedRootsAbsent", "rsaAesHmacRoundTrip", "tls12And13Available",
)
_FIELDS = frozenset((*_STRINGS, *_TRUE_FIELDS, "defaultCaCount"))


class RuntimeFenceRefusal(ValueError):
    """One fixed category; rejected values never enter exceptions or output."""

    def __init__(self) -> None:
        super().__init__(REFUSAL_CODE)


def _refuse() -> None:
    raise RuntimeFenceRefusal() from None


def validate_runtime_fence(value: object) -> dict:
    """Return a fresh bounded projection only after every exact field passes."""
    if type(value) is not dict or len(value) != len(_FIELDS):
        _refuse()
    # Retain one bounded snapshot, so a caller cannot change values between
    # their validation and projection. Nested/freeform values are refused below.
    value = value.copy()
    if len(value) != len(_FIELDS):
        _refuse()
    if any(type(key) is not str for key in value) or frozenset(value) != _FIELDS:
        _refuse()
    for field, expected in _STRINGS.items():
        observed = value[field]
        if type(observed) is not str or observed != expected:
            _refuse()
    for field in _TRUE_FIELDS:
        if type(value[field]) is not bool or value[field] is not True:
            _refuse()
    # bool and float are deliberately refused despite numeric equality in Python.
    if type(value["defaultCaCount"]) is not int or value["defaultCaCount"] != 117:
        _refuse()
    return {
        "contract": value["contract"],
        "passed": value["passed"],
        "runtime": value["runtime"],
        "vendor": value["vendor"],
        "charset": value["charset"],
        "defaultCaSha256": value["defaultCaSha256"],
        "defaultCaCount": value["defaultCaCount"],
        "distrustedRootsAbsent": value["distrustedRootsAbsent"],
        "rsaAesHmacRoundTrip": value["rsaAesHmacRoundTrip"],
        "tls12And13Available": value["tls12And13Available"],
        "scope": value["scope"],
    }


def _unique_pairs(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            _refuse()
        result[key] = value
    return result


def parse_runtime_fence(raw: bytes) -> dict:
    """Require one bounded UTF-8 JSON object; refuse duplicates and extra output."""
    if type(raw) is not bytes or not 0 < len(raw) <= MAX_RUNTIME_FENCE_JSON_BYTES:
        _refuse()
    try:
        value = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_unique_pairs,
            parse_constant=lambda _: _refuse(),
        )
    except (ValueError, UnicodeError, RecursionError):
        _refuse()
    return validate_runtime_fence(value)
