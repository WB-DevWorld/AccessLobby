"""Disposable realm for apps/api/test/external-sign-in-live.test.ts (EXT-001).

The reviewed realm template, plus the outside sign-in service's own client and
one test person. For a loopback Keycloak only; never import it anywhere else.

The file holds no password. Keycloak fills it in from its own environment
variable EXTERNAL_LIVE_PASSWORD while it imports the file.

Usage: render-external-live-realm.py <output.json>
"""
import json
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]


def render() -> dict:
    template = (ROOT / "infra/keycloak/realm.template.json").read_text()
    # Only the browser journey runs the website and the API. Port 9 answers nothing.
    for name, port in (("__WEB_ORIGIN__", "EXTERNAL_LIVE_WEB_PORT"), ("__API_ORIGIN__", "EXTERNAL_LIVE_API_PORT")):
        template = template.replace(name, f"http://127.0.0.1:{int(os.environ.get(port, '9'))}")
    realm = json.loads(template)
    realm["clients"].append({
        "clientId": "accesslobby-external", "name": "AccessLobby for outside apps", "enabled": True,
        "protocol": "openid-connect", "publicClient": True, "standardFlowEnabled": True,
        "implicitFlowEnabled": False, "directAccessGrantsEnabled": False, "serviceAccountsEnabled": False,
        "fullScopeAllowed": False,
        # The test service picks a free port. A real client has one exact address.
        "redirectUris": ["http://127.0.0.1/signed-in"],
        "attributes": {"pkce.code.challenge.method": "S256"},
    })
    realm["users"] = [{
        "username": "ama", "enabled": True, "email": "ama@example.test", "emailVerified": True,
        "firstName": "Ama", "lastName": "Example",
        "credentials": [{"type": "password", "value": "${EXTERNAL_LIVE_PASSWORD}", "temporary": False}],
    }]
    return realm


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    pathlib.Path(sys.argv[1]).write_text(json.dumps(render(), indent=2))
