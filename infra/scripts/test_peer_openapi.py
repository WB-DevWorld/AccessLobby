"""Keep the peer OpenAPI description and error catalogue aligned with the API source.

Standard library only: it runs in the fast-checks job.
"""
from pathlib import Path
import json
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = ROOT / "docs/peers/openapi.json"
PUBLISHED = ROOT / "apps/web/lib/peer-openapi.json"
CATALOGUE = ROOT / "docs/peers/errors.md"
QUICK_START = ROOT / "docs/peers/README.md"
API_SRC = ROOT / "apps/api/src"
CONTROLLERS = API_SRC / "controllers"
METHODS = {"get", "post", "put", "patch", "delete"}


def load_spec():
    return json.loads(SPEC.read_text(encoding="utf-8"))


def api_routes():
    """(METHOD, /path) pairs from the Nest controller decorators."""
    text = "\n".join(path.read_text(encoding="utf-8") for path in sorted(CONTROLLERS.glob("*.ts")))
    return {(method.upper(), "/" + path.lstrip("/"))
            for method, path in re.findall(r"@(Get|Post|Put|Patch|Delete)\('([^']*)'\)", text)}


def source_literals():
    text = "\n".join(p.read_text(encoding="utf-8") for p in sorted(API_SRC.rglob("*.ts")) if not p.name.endswith(".test.ts"))
    return set(re.findall(r"'([^'\n]+)'", text))


def walk(node):
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from walk(value)
    elif isinstance(node, list):
        for value in node:
            yield from walk(value)


def operations(spec):
    for path, item in spec["paths"].items():
        for method, operation in item.items():
            if method in METHODS:
                yield path, method, operation


class PeerOpenApiTests(unittest.TestCase):
    def test_document_is_openapi_31(self):
        spec = load_spec()
        self.assertRegex(spec["openapi"], r"^3\.1\.\d+$")
        for key in ("info", "paths", "components"):
            self.assertIn(key, spec)

    def test_the_website_publishes_this_exact_file(self):
        # The website image is built from apps/web alone, so it carries a copy (DEV-001).
        self.assertEqual(SPEC.read_text(encoding="utf-8"), PUBLISHED.read_text(encoding="utf-8"),
                         "copy docs/peers/openapi.json over apps/web/lib/peer-openapi.json")

    def test_every_path_exists_in_the_api_controller(self):
        routes = api_routes()
        self.assertTrue(routes, "no controller decorators found")
        for path, method, _ in operations(load_spec()):
            controller_path = re.sub(r"\{(\w+)\}", r":\1", path)
            self.assertTrue((method.upper(), controller_path) in routes, f"{method.upper()} {path} is not a route in the controllers")

    def test_peer_surface_excludes_first_party_and_operator_routes(self):
        for path in load_spec()["paths"]:
            self.assertFalse(path.startswith(("/v1/admin", "/v1/account", "/v1/contexts", "/v1/organizations",
                                              "/v1/applications", "/v1/invitations", "/v1/backchannel-logout")), path)

    def test_references_resolve(self):
        spec = load_spec()
        for node in walk(spec):
            target = node.get("$ref")
            if target is None:
                continue
            self.assertTrue(target.startswith("#/"), target)
            current = spec
            for part in target[2:].split("/"):
                self.assertIn(part, current, f"unresolved {target}")
                current = current[part]

    def test_security_requirements_name_defined_schemes(self):
        spec = load_spec()
        schemes = spec["components"]["securitySchemes"]
        for path, method, operation in operations(spec):
            for requirement in operation.get("security", spec.get("security", [])):
                for name in requirement:
                    self.assertIn(name, schemes, f"{method} {path}")

    def test_contract_strings_and_error_codes_come_from_source(self):
        spec = load_spec()
        literals = source_literals()
        catalogue = CATALOGUE.read_text(encoding="utf-8")
        contracts = {node["const"] for node in walk(spec)
                     if isinstance(node.get("const"), str) and node["const"].startswith("accesslobby.")}
        self.assertIn("accesslobby.identity.v0.1", contracts)
        self.assertIn("accesslobby.peer-session.v0.1", contracts)
        for value in contracts:
            self.assertTrue(value in literals, f"contract {value} not found in apps/api/src")
        codes = set()
        for path, method, operation in operations(spec):
            for status, response in operation["responses"].items():
                listed = response.get("x-error-codes", [])
                schema = response.get("content", {}).get("application/json", {}).get("schema", {})
                if schema.get("$ref") in ("#/components/schemas/Error", "#/components/schemas/BudgetError"):
                    self.assertTrue(listed, f"{method} {path} {status} lists no error codes")
                codes.update(listed)
        self.assertTrue(codes)
        for code in codes:
            self.assertTrue(code in literals, f"error code {code} not found in apps/api/src")
            self.assertIn(f"`{code}`", catalogue, f"error code {code} missing from errors.md")

    def test_kit_cross_links_exist(self):
        for doc in (QUICK_START, CATALOGUE):
            text = doc.read_text(encoding="utf-8")
            for href in re.findall(r"\]\(([^)\s#]+)(?:#[^)\s]*)?\)", text):
                if "://" in href:
                    continue
                self.assertTrue((doc.parent / href).exists(), f"{doc.name}: broken link {href}")


if __name__ == "__main__":
    unittest.main()
