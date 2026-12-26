#!/usr/bin/env python3
"""The holding page behind a real Traefik (EA-018): it never answers while the
real route is up, takes over when that route goes, and gives way again.

Uses throwaway containers and one network, and removes only those. Not proof of
staging: Dokploy's own Traefik settings are checked there."""
import json, os, ssl, subprocess, time, urllib.error, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NETWORK, HOST, PORT = "dokploy-network", "web.holding.test", 18443
HTTP_PORT = 18080
TRAEFIK = os.environ.get("HOLDING_TRAEFIK_IMAGE", "traefik:v3.6@sha256:31267173a15b4944e797a76ffd9c419707c8d8b32fe5b610f80cd0cfa05f372d")
IMAGE = os.environ["HOLDING_PAGE_IMAGE"]
PROXY, APP, PROJECT = "al-holding-proxy", "al-holding-app", "al-holding"
ENV = {**os.environ, "HOLDING_PAGE_IMAGE": IMAGE, "HOLDING_PAGE_RULE": f"Host(`{HOST}`)"}
COMPOSE = ["docker", "compose", "-p", PROJECT, "-f", str(ROOT / "infra/holding-page/compose.yaml")]


def run(*command, **options):
    result = subprocess.run(command, capture_output=True, text=True, **options)
    if result.returncode:
        raise SystemExit(f"{' '.join(command[:4])} failed: {result.stderr[-800:]}")
    return result.stdout


def ask(host=HOST, accept="text/html,*/*", method="GET", path="/some/page", plain=False):
    context = ssl.create_default_context()
    context.check_hostname, context.verify_mode = False, ssl.CERT_NONE  # Traefik's own test certificate
    request = urllib.request.Request(f"http://127.0.0.1:{HTTP_PORT}{path}" if plain else f"https://127.0.0.1:{PORT}{path}", method=method,
                                     data=b"a=1" if method == "POST" else None, headers={"Host": host, "Accept": accept})
    try:
        with urllib.request.urlopen(request, timeout=5, context=None if plain else context) as reply:
            return reply.status, dict(reply.headers), reply.read().decode()
    except urllib.error.HTTPError as reply:
        return reply.code, dict(reply.headers), reply.read().decode()


def until(status, seconds=30):
    seen, end = [], time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            answer = ask()
        except OSError:
            answer = (None, {}, "")
        if not seen or seen[-1] != answer[0]:
            seen.append(answer[0])
        if answer[0] == status:
            return answer, seen
        time.sleep(0.25)
    raise AssertionError(f"expected {status}, saw {seen}")


def start_app():
    run("docker", "run", "-d", "--name", APP, "--network", NETWORK,
        "-l", "traefik.enable=true", "-l", f"traefik.http.routers.app.rule=Host(`{HOST}`)",
        "-l", "traefik.http.routers.app.entrypoints=websecure", "-l", "traefik.http.routers.app.tls=true",
        "-l", f"traefik.http.routers.app-http.rule=Host(`{HOST}`)", "-l", "traefik.http.routers.app-http.entrypoints=web",
        "-l", "traefik.http.services.app.loadbalancer.server.port=80", IMAGE,
        "sh", "-c", "echo 'server { listen 80; location / { return 200 real; } }' > /etc/nginx/conf.d/default.conf && exec nginx -g 'daemon off;'")


def main():
    made_network = NETWORK not in run("docker", "network", "ls", "--format", "{{.Name}}").split()
    if made_network:
        run("docker", "network", "create", NETWORK)
    try:
        run("docker", "run", "-d", "--name", PROXY, "--network", NETWORK, "-p", f"127.0.0.1:{PORT}:443", "-p", f"127.0.0.1:{HTTP_PORT}:80",
            "-v", "/var/run/docker.sock:/var/run/docker.sock:ro", TRAEFIK, "--providers.docker=true",
            "--providers.docker.exposedbydefault=false", "--entrypoints.websecure.address=:443",
            "--entrypoints.web.address=:80")
        answer, _ = until(404)
        assert "404 page not found" in answer[2], "The gap this page closes is no longer what Traefik answers"
        run(*COMPOSE, "up", "-d", "--wait", env=ENV)
        (_, headers, body), _ = until(503)
        assert headers["Retry-After"] == "60" and headers["Cache-Control"] == "no-store" and "text/html" in headers["Content-Type"]
        assert "<h1>AccessLobby is unavailable right now</h1>" in body and "may not have been saved" in body and 'href="https://status.accesslobby.com"' in body
        status, headers, body = ask(accept="application/json")
        assert status == 503 and headers["Retry-After"] == "60" and json.loads(body) == {"error": "temporarily_unavailable"}
        assert ask(method="POST")[0] == 503, "A form sent during an install gets the page too"
        assert ask(path="/holding.html")[0] == 503 and ask(host="other.test")[0] == 404
        assert ask(plain=True)[0] == 503, "Plain http gets the page too"
        start_app()
        until(200)
        assert ask(plain=True)[2] == "real", "Plain http goes to the real route while it is up"
        assert all(ask()[2] == "real" for _ in range(40)), "The real route always wins while it is up"
        run("docker", "stop", "-t", "1", APP)
        _, seen = until(503)
        assert 404 not in seen, f"The bare 404 came back: {seen}"
        run("docker", "start", APP)
        until(200)
        assert all(ask()[2] == "real" for _ in range(40))
        print("PASS holding page answers only while the real route is gone; browsers get the page, clients get JSON")
    finally:
        subprocess.run([*COMPOSE, "down"], env=ENV, capture_output=True)
        subprocess.run(["docker", "rm", "-f", PROXY, APP], capture_output=True)
        if made_network:
            subprocess.run(["docker", "network", "rm", NETWORK], capture_output=True)


if __name__ == "__main__":
    main()
