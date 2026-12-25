#!/usr/bin/env python3
"""Run the real gateway configuration against substitute IAM and API servers.

Proves that a closed or unavailable registration setting stops new accounts at
the gateway while ordinary sign-in keeps working. Needs Docker, no credentials.
"""
import subprocess
import sys
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
IMAGE = sys.argv[1] if len(sys.argv) > 1 else "nginx:1.31.11-alpine-slim"
REALM = "/realms/accesslobby-first-party"
IAM = ("server { listen 8080;"
       # Sent with pages here and left out of resources below, to see the gateway fill it in.
       " location / { add_header Strict-Transport-Security \"max-age=31536000; includeSubDomains\"; return 200 \"iam $request_method $request_uri\"; }"
       # Keycloak serves theme resources with a 30-day max-age.
       " location /resources/ { add_header Cache-Control \"max-age=2592000\"; return 200 \"iam resource $request_uri\"; } }")
API = "server { listen 3001; location / { return 404; } location = /v1/public/registration { return %s; } }"


def docker(*args, check=True, **options):
    return subprocess.run(["docker", *args], check=check, capture_output=True, text=True, timeout=120, **options)


def main():
    run = "al-gate-" + uuid.uuid4().hex[:8]
    names = {name: f"{run}-{name}" for name in ("net", "iam", "api", "gateway")}
    failures = []

    def server(name, alias, config):
        docker("rm", "--force", names[name], check=False)
        docker("run", "--detach", "--name", names[name], "--network", names["net"], "--network-alias", alias,
               "--env", "CONFIG=" + config, "--entrypoint", "/bin/sh", IMAGE, "-c",
               'printf "%s" "$CONFIG" > /etc/nginx/conf.d/default.conf && exec nginx -g "daemon off;"')

    def request(path, method="GET", client=None):
        # BusyBox wget reads the body on success and reports the status line on failure.
        post = ["--post-data", "a=1"] if method == "POST" else []
        # A fresh visitor address per request keeps the abuse limits out of the
        # gate checks; the limit checks below pass a fixed one.
        visitor = client or "198.51.100." + str(uuid.uuid4().int % 250 + 1) + "-" + uuid.uuid4().hex[:6]
        result = docker("exec", names["gateway"], "wget", "-S", "-O", "-", "-T", "8", *post,
                        "--header", "CF-Connecting-IP: " + visitor,
                        "http://127.0.0.1:8080" + path, check=False)
        status = next((line.split()[1] for line in result.stderr.splitlines() if line.strip().startswith("HTTP/")), "none")
        return status, result.stdout

    def expect(label, path, status, method="GET", body=None):
        for _ in range(15):
            seen, text = request(path, method)
            if seen == status and (body is None or body in text):
                return
            time.sleep(1)
        failures.append(f"{label}: expected {status}, saw {seen}")

    gated = [(REALM + "/protocol/openid-connect/registrations?client_id=x", "GET"),
             (REALM + "/login-actions/registration?session_code=x", "GET"),
             (REALM + "/login-actions/registration?session_code=x", "POST")]
    try:
        docker("network", "create", "--internal", names["net"])
        server("iam", "iam", IAM)
        docker("create", "--name", names["gateway"], "--network", names["net"], IMAGE)
        docker("cp", str(ROOT / "infra/iam-gateway/default.conf"), names["gateway"] + ":/etc/nginx/conf.d/default.conf")
        docker("start", names["gateway"])
        # The API does not exist yet: sign-in works and registration is refused.
        expect("sign-in without API", REALM + "/protocol/openid-connect/auth?client_id=x", "200", body="iam GET")
        expect("sign-in post without API", REALM + "/login-actions/authenticate?session_code=x", "200", "POST", "iam POST")
        for path, method in gated:
            expect("registration without API", path, "403", method)
        for answer, status in (("204", "200"), ("403", "403"), ("503", "403"), ("200", "200")):
            server("api", "accesslobby-registration", API % answer)
            for path, method in gated:
                expect(f"registration with API {answer}", path, status, method, f"iam {method} {path}" if status == "200" else None)
            expect(f"sign-in with API {answer}", REALM + "/login-actions/authenticate?session_code=x", "200", "POST", "iam POST")
        for path in ("/login-actions/registration/", "/login-actions/Registration", "/login-actions/registration/x",
                     "/protocol/openid-connect/registrations/", "/protocol/OpenID-Connect/registrations"):
            expect("other spelling " + path, REALM + path, "404")
        # Encoded and dotted forms normalise to the exact path, so they are checked too.
        server("api", "accesslobby-registration", API % "403")
        for path in ("/login-actions/%72egistration", "/login-actions//registration", "/login-actions/x/../registration"):
            expect("normalised spelling " + path, REALM + path, "403")
        expect("internal check is private", "/_accesslobby_registration", "404")
        # ADR 033: the gateway names the app that started sign-in. This API
        # closes only "closed-app"; a value outside the client ID alphabet is
        # not passed on, so the AccessLobby-wide answer decides.
        server("api", "accesslobby-registration", "server { listen 3001; location / { return 404; }"
               " location = /v1/public/registration { if ($arg_client_id = closed-app) { return 403; }"
               " if ($arg_client_id = '') { return 204; } if ($arg_client_id = open-app) { return 204; } return 418; } }")
        for query, status in (("client_id=closed-app", "403"), ("client_id=open-app", "200"),
                              ("tab_id=t&client_id=closed-app&session_code=x", "403"), ("client_id=closed-app&client_id=open-app", "403"),
                              ("client_id=Closed%2Dapp", "200"), ("session_code=x", "200")):
            for base in (REALM + "/protocol/openid-connect/registrations?", REALM + "/login-actions/registration?"):
                for method in ("GET", "POST"):
                    if method == "POST" and "openid-connect" in base:
                        continue
                    expect(f"app sign-up {query} {method}", base + query, status, method)
        # The sign-in page's status check answers the same, and only for GET.
        for query, status in (("client_id=closed-app", "403"), ("client_id=open-app", "204"), ("client_id=Closed%2Dapp", "204"),
                              ("", "204"), ("client_id=closed-app&x=1", "403")):
            expect(f"sign-up status {query}", "/accesslobby/sign-up?" + query, status)
        expect("sign-up status POST", "/accesslobby/sign-up?client_id=open-app", "403", "POST")
        # Abuse limits: one visitor's form posts are refused with 429 past the
        # burst, another visitor and ordinary pages are unaffected.
        server("api", "accesslobby-registration", API % "204")
        expect("registration open again", gated[2][0], "200", "POST")
        for label, path, allowed in (("sign-up", "/login-actions/registration?session_code=x", 20),
                                     ("reset", "/login-actions/reset-credentials?session_code=x", 5),
                                     ("password", "/login-actions/authenticate?session_code=x", 10)):
            visitor = "203.0.113." + str(uuid.uuid4().int % 250 + 1)
            seen = [request(REALM + path, "POST", visitor)[0] for _ in range(allowed + 3)]
            if seen[:allowed] != ["200"] * allowed or seen[-1] != "429":
                failures.append(f"{label} limit: saw {seen}")
            if request(REALM + path, "POST")[0] != "200":
                failures.append(f"{label} limit leaked to another visitor")
            if request(REALM + "/protocol/openid-connect/auth?client_id=x", "GET", visitor)[0] != "200":
                failures.append(f"{label} limit blocked an ordinary sign-in page")
        # Our theme's files revalidate within five minutes; engine files keep Keycloak's caching.
        def cache_control(path):
            result = docker("exec", names["gateway"], "wget", "-S", "-O", "-", "-T", "8", "http://127.0.0.1:8080" + path, check=False)
            values = [line.split(":", 1)[1].strip() for line in result.stderr.splitlines() if line.strip().lower().startswith("cache-control:")]
            return values, result.stdout
        theme = "/resources/abc12/login/accesslobby/css/accesslobby.css"
        values, body = cache_control(theme)
        if values != ["public, max-age=300"] or body != "iam resource " + theme:
            failures.append(f"theme resource caching: saw {values} {body!r}")
        values, _ = cache_control("/resources/abc12/login/keycloak.v2/css/styles.css")
        if values != ["max-age=2592000"]:
            failures.append(f"engine resource caching changed: saw {values}")
        # Every answer says HTTPS only, exactly once, and the gateway's own pages name their encoding.
        # BusyBox wget hides the headers of an error answer, so this sends the request itself. The
        # pause keeps the connection open: NGINX drops a proxied request whose sender hangs up.
        def headers_of(path):
            script = 'printf "GET %s HTTP/1.0\\r\\n\\r\\n" "$1"; sleep 1'
            result = docker("exec", names["gateway"], "sh", "-c", "{ " + script + "; } | nc -w 8 127.0.0.1 8080", "sh", path, check=False)
            head = result.stdout.replace("\r\n", "\n").partition("\n\n")[0]
            pairs = [line.split(":", 1) for line in head.splitlines()[1:] if ":" in line]
            return lambda name: [value.strip() for key, value in pairs if key.lower() == name]
        own, engine = ["max-age=31536000"], ["max-age=31536000; includeSubDomains"]
        for path, wanted in (("/", own), (theme, own), ("/resources/abc12/login/keycloak.v2/css/styles.css", own),
                             ("/accesslobby/sign-up?client_id=open-app", own), (REALM + "/protocol/openid-connect/auth?client_id=x", engine)):
            header = headers_of(path)
            if header("strict-transport-security") != wanted:
                failures.append(f"HTTPS-only header on {path}: saw {header('strict-transport-security')}")
            if path == "/" and header("content-type") != ["text/html; charset=utf-8"]:
                failures.append(f"gateway page encoding: saw {header('content-type')}")
        # EA-015: while Keycloak restarts, people get a page that says so, with a
        # 5xx status for apps and monitoring, not the web server's bare error.
        docker("rm", "--force", names["iam"], check=False)
        for path, method in ((REALM + "/protocol/openid-connect/auth?client_id=x", "GET"), (gated[2][0], "POST"),
                             (REALM + "/login-actions/authenticate?session_code=x", "POST")):
            expect("sign-in service down", path, "503", method)
        if failures:
            print(docker("logs", "--tail", "30", names["gateway"], check=False).stderr)
    finally:
        for name in ("gateway", "api", "iam"):
            docker("rm", "--force", names[name], check=False)
        docker("network", "rm", names["net"], check=False)
    for failure in failures:
        print("FAIL", failure)
    print("registration gate:", "FAILED" if failures else "passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
