import contextlib
import io
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).parent))
from iam_archive_runtime import (
    MAX_RUNTIME_FENCE_JSON_BYTES, REFUSAL_CODE, RuntimeFenceRefusal,
    parse_runtime_fence, validate_runtime_fence,
)


def native_shape():
    # The real native RuntimeFence's public wire contract, not an image claim.
    return {
        "contract": "accesslobby.owned-jre-core.v1", "passed": True,
        "runtime": "21.0.13.1+2-LTS", "vendor": "Eclipse Adoptium", "charset": "UTF-8",
        "defaultCaSha256": "868c92b50f99bcb97b1b84b87850a69623264972b3e18e868646a894535980a5",
        "defaultCaCount": 117, "distrustedRootsAbsent": True,
        "rsaAesHmacRoundTrip": True, "tls12And13Available": True,
        "scope": "separate local component JVM; no server TLS, SMTP or running Keycloak acceptance",
    }


class ArchiveRuntimeTests(unittest.TestCase):
    def refused(self, function, value):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            with self.assertRaises(RuntimeFenceRefusal) as caught:
                function(value)
        self.assertEqual(str(caught.exception), REFUSAL_CODE)
        self.assertIsNone(caught.exception.__cause__)
        self.assertTrue(caught.exception.__suppress_context__)
        self.assertEqual(out.getvalue(), "")
        self.assertEqual(err.getvalue(), "")

    def test_exact_public_native_shape_returns_fresh_bounded_metadata(self):
        value = native_shape()
        result = validate_runtime_fence(value)
        self.assertEqual(result, value)
        self.assertIsNot(result, value)
        result["vendor"] = "changed caller result"
        self.assertEqual(value["vendor"], "Eclipse Adoptium")
        self.assertEqual(parse_runtime_fence(json.dumps(value).encode() + b"\n"), value)

    def test_changed_runtime_vendor_ca_charset_contract_or_scope_refuses(self):
        changes = {
            "runtime": ["21.0.13+8-LTS", "21.0.13.1+2", "26.8.2", None],
            "vendor": ["Red Hat, Inc.", "Eclipse Adoptium ", None],
            "defaultCaSha256": ["0" * 64, native_shape()["defaultCaSha256"].upper(), None],
            "charset": ["ISO-8859-1", "utf-8", None],
            "contract": ["accesslobby.owned-jre-core.v2", None],
            "scope": ["running Keycloak verified", "", None],
        }
        for field, replacements in changes.items():
            for replacement in replacements:
                with self.subTest(field=field, replacementType=type(replacement).__name__):
                    value = native_shape(); value[field] = replacement
                    self.refused(validate_runtime_fence, value)

    def test_each_security_flag_requires_true_boolean_not_truthy_values(self):
        for field in ("passed", "distrustedRootsAbsent", "rsaAesHmacRoundTrip", "tls12And13Available"):
            for replacement in (False, 1, 0, "true", None, [], {}):
                with self.subTest(field=field, replacementType=type(replacement).__name__):
                    value = native_shape(); value[field] = replacement
                    self.refused(validate_runtime_fence, value)

    def test_root_count_is_exact_integer_never_boolean_float_or_string(self):
        for count in (True, False, 117.0, "117", 116, 118, -1, None):
            with self.subTest(countType=type(count).__name__):
                value = native_shape(); value["defaultCaCount"] = count
                self.refused(validate_runtime_fence, value)

    def test_all_missing_and_extra_fields_refuse_without_echoing_private_data(self):
        for field in native_shape():
            value = native_shape(); del value[field]
            self.refused(validate_runtime_fence, value)
        value = native_shape(); value["privateEnvironment"] = "fixture-private-value-must-not-escape"
        self.refused(validate_runtime_fence, value)
        value = native_shape(); value["vendor"] = "fixture-private-value-must-not-escape"
        self.refused(validate_runtime_fence, value)

    def test_non_json_types_and_hostile_objects_never_invoke_private_rendering(self):
        class PrivateObject:
            def __repr__(self):
                raise AssertionError("private value was rendered")

            def __eq__(self, other):
                raise AssertionError("private equality was invoked")

        class PrivateDictionary(dict):
            def __getitem__(self, key):
                raise AssertionError("private dictionary was inspected")

        for value in (None, True, [], (), 117, "private", PrivateObject(), PrivateDictionary(native_shape())):
            self.refused(validate_runtime_fence, value)
        value = native_shape(); value["vendor"] = PrivateObject()
        self.refused(validate_runtime_fence, value)

    def test_duplicate_keys_and_two_documents_are_not_a_single_probe(self):
        raw = json.dumps(native_shape()).encode()
        duplicate = raw[:-1] + b', "vendor":"Eclipse Adoptium"}'
        self.refused(parse_runtime_fence, duplicate)
        self.refused(parse_runtime_fence, raw + b"\n" + raw)
        self.refused(parse_runtime_fence, b"JVM private diagnostic\n" + raw)
        self.refused(parse_runtime_fence, raw + b"\nprivate diagnostic")

    def test_invalid_utf8_nonfinite_constants_and_malformed_json_are_fixed_refusals(self):
        for raw in (b"\xffprivate", b"", b"{private", b"null", b"[]", b"true", b"117"):
            self.refused(parse_runtime_fence, raw)
        for constant in (b"NaN", b"Infinity", b"-Infinity", b"1e9999"):
            raw = json.dumps(native_shape()).encode().replace(b'"defaultCaCount": 117', b'"defaultCaCount": ' + constant)
            self.refused(parse_runtime_fence, raw)
        self.refused(parse_runtime_fence, b"[" * 1100 + b"]" * 1100)

    def test_exact_byte_budget_and_utf8_wire_encoding_are_enforced(self):
        raw = json.dumps(native_shape()).encode()
        padded = raw + b" " * (MAX_RUNTIME_FENCE_JSON_BYTES - len(raw))
        self.assertEqual(parse_runtime_fence(padded), native_shape())
        self.refused(parse_runtime_fence, padded + b" ")
        for value in (raw.decode(), bytearray(raw), memoryview(raw), None, 117):
            self.refused(parse_runtime_fence, value)
        self.refused(parse_runtime_fence, json.dumps(native_shape()).encode("utf-16"))
        self.refused(parse_runtime_fence, b"\xef\xbb\xbf" + raw)


if __name__ == "__main__":
    unittest.main()
