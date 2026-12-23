#!/usr/bin/env python3
"""Rehearse three-server production on one computer (HOST-002).

Each "server" is its own Docker engine with its own address on one private
network, so the real Compose files run unchanged, port publishing included.
HAProxy stands in for the load balancer and ends HTTPS with a throwaway
certificate. Not rehearsed: OVH's load balancer, Traefik, Cloudflare and Dokploy.

    three_server_rehearsal.py up     build the three servers (image variables below)
    three_server_rehearsal.py test   lose each server in turn and measure
    three_server_rehearsal.py down   remove everything this script made

Needs IAM_IMAGE, API_IMAGE, WEB_IMAGE and IAM_GATEWAY_IMAGE as images in the
local Docker engine, about 12 GB of memory and root for the test addresses.
"""
import contextlib
import json
import os
import pathlib
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlencode, urlsplit

for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"):
    os.environ.pop(name, None)
ROOT = pathlib.Path(__file__).resolve().parents[2]
STATE = pathlib.Path(os.environ.get("REHEARSAL_STATE", "/tmp/accesslobby-three-servers"))
PREFIX = "alr3"
NETWORK, SUBNET = f"{PREFIX}-private", "10.77.0.0/24"
NODES = {"app1": "10.77.0.11", "app2": "10.77.0.12", "db": "10.77.0.13"}
BALANCER = "10.77.0.20"
APP, ACCOUNTS, API = "app.accesslobby.test", "accounts.accesslobby.test", "api.accesslobby.test"
ISSUER = f"https://{ACCOUNTS}/realms/accesslobby-first-party"
IMAGES = ("IAM_IMAGE", "API_IMAGE", "WEB_IMAGE", "IAM_GATEWAY_IMAGE")
USER, PASSWORD = "rehearsal", "rehearsal-only-long-password"
POSTGRES = next(line.split("image: ", 1)[1].strip() for line in
                (ROOT / "compose.production-database.yaml").read_text().splitlines() if "image: postgres:" in line)


def run(*command, check=True, stdin=None, timeout=600):
    result = subprocess.run(command, input=stdin, capture_output=True, text=True, timeout=timeout)
    if check and result.returncode:
        raise SystemExit(f"{' '.join(command[:8])}: {result.stderr[-3000:]}{result.stdout[-1000:]}")
    return result.stdout


def node(name, *command, **options):
    return run("docker", "exec", *(["-i"] if options.get("stdin") else []), f"{PREFIX}-{name}", *command, **options)


def together(*work):
    errors = []

    def guarded(item):
        try:
            item()
        except (Exception, SystemExit) as error:
            errors.append(error)
    threads = [threading.Thread(target=guarded, args=(item,)) for item in work]
    [thread.start() for thread in threads]
    [thread.join() for thread in threads]
    if errors:
        raise SystemExit("; ".join(str(error) for error in errors))


def compose(name, kind, *arguments, **options):
    files = ["-f", f"/srv/accesslobby/code/compose.production-{kind}.yaml"]
    files += ["-f", "/srv/accesslobby/rehearsal.yaml"] if kind == "app" else []
    return node(name, "docker", "compose", "--project-directory", "/srv/accesslobby/code", "-p", kind,
                "--env-file", f"/srv/accesslobby/{kind}.env", *files, *arguments, **options)


def copy_in(name, source, target):
    run("docker", "cp", str(source), f"{PREFIX}-{name}:{target}")


def write_env(name, kind, values):
    path = STATE / f"{name}-{kind}.env"
    path.write_text("".join(f"{key}={value}\n" for key, value in values.items()))
    copy_in(name, path, f"/srv/accesslobby/{kind}.env")


def app_env(name, database, saved):
    return {**saved, "NODE_PRIVATE_IP": NODES[name], "DATABASE_PRIVATE_IP": database}


def database_env(name, role, primary, saved):
    return {**saved, "NODE_PRIVATE_IP": NODES[name], "DATABASE_ROLE": role, "PRIMARY_PRIVATE_IP": primary}


def certificates():
    tls = STATE / "tls"
    run("bash", str(ROOT / "infra/production/make-private-certificates.sh"), str(tls), ACCOUNTS)
    run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={APP}", "-days", "2",
        "-CA", str(tls / "ca.crt"), "-CAkey", str(tls / "ca.key"), "-addext", "basicConstraints=critical,CA:FALSE",
        "-addext", "subjectAltName=" + ",".join(f"DNS:{host}" for host in (APP, ACCOUNTS, API)),
        "-keyout", str(tls / "balancer.key"), "-out", str(tls / "balancer.crt"))
    (tls / "balancer.pem").write_text((tls / "balancer.crt").read_text() + (tls / "balancer.key").read_text())
    return tls


def haproxy():
    lines = ["global", "  log stdout format raw local0", "defaults", "  mode http", "  timeout connect 3s",
             "  timeout client 60s", "  timeout server 60s", "  option redispatch",
             "frontend public", "  bind :443 ssl crt /etc/balancer/balancer.pem",
             "  http-request set-header X-Forwarded-Proto https", "  http-request set-header X-Forwarded-For %[src]"]
    ports = {APP: 3000, ACCOUNTS: 8080, API: 3001}
    lines += [f"  use_backend {host.split('.')[0]} if {{ hdr(host) -i {host} }}" for host in ports]
    for host, port in ports.items():
        # The same check the real load balancer uses: every 3 seconds, out after 2 failures.
        lines += [f"backend {host.split('.')[0]}", "  balance roundrobin", "  option httpchk GET /health"]
        lines += [f"  server {name} {NODES[name]}:{port} check port 8081 inter 3s fall 2 rise 2 on-marked-down shutdown-sessions"
                  for name in ("app1", "app2")]
    return "\n".join(lines) + "\n"


def start_nodes(images):
    run("docker", "network", "create", "--subnet", SUBNET, NETWORK)
    for name, address in NODES.items():
        run("docker", "run", "-d", "--privileged", "--name", f"{PREFIX}-{name}", "--hostname", name, "--network", NETWORK,
            "--ip", address, "-v", f"{PREFIX}-{name}:/var/lib/docker", "-e", "DOCKER_TLS_CERTDIR=", "docker:29-dind")

    def prepare(name):
        wait(lambda: node(name, "docker", "info", check=False).count("Server Version") == 1, 60, f"{name} engine")
        wanted = [POSTGRES] if name == "db" else [*images.values(), POSTGRES]
        # Loaded by tag: a digest does not survive docker save.
        tags = [image.split("@")[0] for image in wanted]
        subprocess.run(f"docker save {' '.join(tags)} | docker exec -i {PREFIX}-{name} docker load", shell=True,
                       check=True, capture_output=True, timeout=600)
        node(name, "mkdir", "-p", "/srv/accesslobby/code/infra", "/srv/accesslobby/files/keycloak-import")
        for file in ("compose.production-app.yaml", "compose.production-database.yaml", "infra/production", "infra/keycloak"):
            copy_in(name, ROOT / file, f"/srv/accesslobby/code/{file}")
        node(name, "sed", "-i", f"s#{POSTGRES}#{tags[-1]}#", "/srv/accesslobby/code/compose.production-database.yaml")
        node(name, "mkdir", "/srv/accesslobby/files/private-tls")
        # Server 2 has both jobs. On real servers its two Dokploy services have a folder each.
        for folder in {"app1": ["application"], "app2": ["application", "database"], "db": ["database"]}[name]:
            copy_in(name, f"{STATE}/tls/{folder}/.", "/srv/accesslobby/files/private-tls/")
        copy_in(name, STATE / "realm.json", "/srv/accesslobby/files/keycloak-import/accesslobby-first-party-realm.json")
        copy_in(name, STATE / "rehearsal.yaml", "/srv/accesslobby/rehearsal.yaml")
    together(*(lambda name=name: prepare(name) for name in NODES))


def wait(ready, seconds, what):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        with contextlib.suppress(Exception):
            if ready():
                return
        time.sleep(1)
    raise SystemExit(f"timed out waiting for {what}")


def up():
    images = {name: os.environ[name] for name in IMAGES}
    if STATE.exists():
        raise SystemExit(f"{STATE} exists: run down first")
    STATE.mkdir(mode=0o700)
    tls = certificates()
    generated = ROOT / "infra/keycloak/generated/accesslobby-first-party-realm.json"
    subprocess.run([sys.executable, str(ROOT / "infra/scripts/render-realm.py")], check=True, capture_output=True,
                   env={**os.environ, "WEB_BASE_URL": f"https://{APP}", "API_PUBLIC_ORIGIN": f"https://{API}"})
    shutil.move(generated, STATE / "realm.json")
    # What Dokploy's Traefik does on a real server.
    (STATE / "rehearsal.yaml").write_text(json.dumps({"services": {
        name: {"ports": ["${NODE_PRIVATE_IP}:%d:%d" % (port, port)], "networks": ["edge"]}
        for name, port in (("web", 3000), ("api", 3001), ("iam-gateway", 8080))}, "networks": {"edge": {}}}))
    saved = {**images, "GIT_SHA": "0" * 40, "WEB_BASE_URL": f"https://{APP}", "IAM_PUBLIC_ORIGIN": f"https://{ACCOUNTS}", "IAM_PUBLIC_HOST": ACCOUNTS,
             "OIDC_ISSUER": ISSUER, "ALLOWED_CLIENT_IDS": "accesslobby-web", "IAM_ADMIN_USERNAME": "rehearsal-admin",
             **{key: secrets.token_hex(32) for key in ("IAM_DB_PASSWORD", "IDENTITY_DB_PASSWORD", "IAM_ADMIN_PASSWORD",
                "API_DATABASE_PASSWORD", "ACTIVATION_WORKER_SECRET", "REPLICATION_PASSWORD")},
             "SESSION_SECRET": secrets.token_urlsafe(32)}
    (STATE / "saved.json").write_text(json.dumps(saved))
    start_nodes(images)
    (STATE / "haproxy.cfg").write_text(haproxy())
    run("docker", "create", "--name", f"{PREFIX}-balancer", "--user", "0", "--network", NETWORK, "--ip", BALANCER,
        "haproxy:3.2-alpine")
    run("docker", "cp", str(tls), f"{PREFIX}-balancer:/etc/balancer")
    run("docker", "cp", str(STATE / "haproxy.cfg"), f"{PREFIX}-balancer:/usr/local/etc/haproxy/haproxy.cfg")
    run("docker", "start", f"{PREFIX}-balancer")
    started = time.monotonic()
    write_env("db", "database", database_env("db", "primary", "", saved))
    compose("db", "database", "up", "-d", "--wait")
    write_env("app2", "database", database_env("app2", "standby", NODES["db"], saved))
    compose("app2", "database", "up", "-d", "--wait")
    # One application server at a time, as on the real servers.
    for name in ("app1", "app2"):
        write_env(name, "app", app_env(name, NODES["db"], saved))
        compose(name, "app", "up", "-d", timeout=900)
        wait(lambda: healthy(name), 120, f"{name} health")
        print(f"{name} serves after {time.monotonic() - started:.0f} s", flush=True)
    kcadm = "/opt/keycloak/bin/kcadm.sh"
    script = f"""{kcadm} config credentials --config /tmp/k --server http://localhost:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"
{kcadm} create users --config /tmp/k -r accesslobby-first-party -s username={USER} -s enabled=true -s emailVerified=true -s email={USER}@example.test -s firstName=Re -s lastName=Hearsal
{kcadm} set-password --config /tmp/k -r accesslobby-first-party --username {USER} --new-password {PASSWORD}
rm -f /tmp/k"""
    compose("app1", "app", "exec", "-T", "iam", "bash", "-ec", script)


def healthy(name):
    import urllib.request
    with urllib.request.urlopen(f"http://{NODES[name]}:8081/health", timeout=5) as response:
        return response.status == 200


def browser():
    """The project's own HTTP sign-in, pointed at the balancer."""
    os.environ["SSL_CERT_FILE"] = str(STATE / "tls/ca.crt")
    real = socket.getaddrinfo
    if not getattr(socket, "_rehearsal", False):
        socket.getaddrinfo = lambda host, *rest, **more: real(BALANCER if host in (APP, ACCOUNTS, API) else host, *rest, **more)
        socket._rehearsal = True
    sys.path.insert(0, str(ROOT / "infra/scripts"))
    import sign_in_journey as journey
    return journey, journey.Browser(f"https://{APP}", ISSUER)


def sign_in():
    journey, person = browser()
    url, html = person.follow(f"https://{APP}/auth/login?" + urlencode({"returnTo": "/identity"}))
    form = next(form for form in journey.Forms(html).forms if form["id"] == "kc-form-login")
    url, html = person.follow(form["action"], {"username": USER, "password": PASSWORD, "credentialId": ""})
    if urlsplit(url).netloc != APP:
        raise SystemExit("sign-in did not finish")
    return person


def still_signed_in(person):
    """On the website, and at the sign-in service without asking for the password again."""
    url, html = person.follow(f"https://{APP}/identity")
    website = urlsplit(url).path == "/identity" and 'href="/sign-out"' in html
    query = urlencode({"client_id": "accesslobby-web", "response_type": "code", "scope": "openid", "prompt": "none", "state": "s",
                       "redirect_uri": f"https://{APP}/auth/callback", "code_challenge_method": "S256", "code_challenge": "A" * 43})
    status, location, _ = person.open(f"{ISSUER}/protocol/openid-connect/auth?{query}")
    return website and "code" in parse_qs(urlsplit(location or "").query)


class Prober:
    """Asks for the website, the API and sign-in twice a second and keeps the failures."""
    urls = {"website": (f"https://{APP}", "/robots.txt"), "api": (f"https://{API}", "/health/ready"),
            "sign-in": (ISSUER, "/.well-known/openid-configuration")}

    def __enter__(self):
        import urllib.request
        browser()
        self.failed, self.count, self.stopping = {name: [] for name in self.urls}, 0, False

        def watch(name, url):
            while not self.stopping:
                at = time.monotonic()
                try:
                    with urllib.request.urlopen(url, timeout=5) as response:
                        response.read()
                except OSError:
                    self.failed[name].append((at, time.monotonic()))
                self.count += 1
                time.sleep(max(0, 0.5 - (time.monotonic() - at)))
        self.threads = [threading.Thread(target=watch, args=(name, base + path)) for name, (base, path) in self.urls.items()]
        [thread.start() for thread in self.threads]
        return self

    def __exit__(self, *_):
        self.stopping = True
        [thread.join() for thread in self.threads]

    def report(self):
        """Per address: failed requests, and seconds from the first failure's start to the last one's end."""
        return {name: {"failed": len(times), "seconds": round(times[-1][1] - times[0][0], 1) if times else 0}
                for name, times in self.failed.items()}


def sql(name, service, statement):
    user, database = ("keycloak", "keycloak") if service == "iam-db" else ("accesslobby", "accesslobby")
    return compose(name, "database", "exec", "-T", service, "psql", "-U", user, "-d", database, "-qAtc", statement).strip()


def cluster_size(name):
    metrics = compose(name, "app", "exec", "-T", "iam", "bash", "-c",
                      "exec 3<>/dev/tcp/127.0.0.1/9000; printf 'GET /metrics HTTP/1.0\\r\\n\\r\\n' >&3; cat <&3")
    return max((int(float(line.rsplit(" ", 1)[1])) for line in metrics.splitlines()
                if line.startswith("vendor_cluster_size") or line.startswith("vendor_cache_manager_default_cluster_size")), default=0)


def record(results, name, passed, **facts):
    results.append({"check": name, "passed": bool(passed), **facts})
    print(json.dumps(results[-1]), flush=True)


def test():
    saved, results = json.loads((STATE / "saved.json").read_text()), []
    record(results, "both sign-in services form one cluster", cluster_size("app1") == cluster_size("app2") == 2)
    lag = [sql("db", service, "SELECT count(*) FROM pg_stat_replication WHERE state='streaming'") for service in ("iam-db", "identity-db")]
    record(results, "both databases stream to the live copy", lag == ["1", "1"])
    plain = subprocess.run(["docker", "exec", f"{PREFIX}-app1", "docker", "run", "--rm", "-e", "PGPASSWORD=" + saved["IDENTITY_DB_PASSWORD"],
                            POSTGRES.split("@")[0], "psql", f"host={NODES['db']} port=5433 user=accesslobby dbname=accesslobby sslmode=disable",
                            "-c", "select 1"], capture_output=True, text=True, timeout=60)
    record(results, "the databases refuse an unencrypted connection", plain.returncode and "no encryption" in plain.stderr)
    person = sign_in()
    record(results, "a person signs in through the balancer", still_signed_in(person))

    for lost, other in (("app1", "app2"), ("app2", "app1")):
        with Prober() as prober:
            time.sleep(2)
            run("docker", "kill", f"{PREFIX}-{lost}")
            time.sleep(20)
            kept, fresh = still_signed_in(person), still_signed_in(sign_in())
        record(results, f"{lost} is lost: people stay signed in and new sign-ins work", kept and fresh, outage=prober.report())
        run("docker", "start", f"{PREFIX}-{lost}")
        wait(lambda: healthy(lost), 240, f"{lost} to return")
        wait(lambda: cluster_size(other) == 2, 60, "the cluster to rejoin")
        time.sleep(8)
        record(results, f"{lost} returns by itself", still_signed_in(person))

    with Prober() as prober:
        time.sleep(2)
        compose("app1", "app", "stop", "node-health")
        time.sleep(10)
        compose("app1", "app", "up", "-d", "--force-recreate", timeout=900)
        wait(lambda: healthy("app1"), 240, "app1 after its install")
        time.sleep(8)
    record(results, "an install on one server, taken out of use first, is not noticed",
           not any(entry["failed"] for entry in prober.report().values()), requests=prober.count, outage=prober.report())

    before = sql("db", "iam-db", "SELECT count(*) FROM user_entity")
    wait(lambda: sql("db", "iam-db", "SELECT pg_wal_lsn_diff(sent_lsn,replay_lsn)<1 FROM pg_stat_replication") == "t", 30, "replication")
    refused = subprocess.run(
        ["docker", "exec", f"{PREFIX}-app2", "sh", "/srv/accesslobby/code/infra/production/promote-standby.sh"],
        capture_output=True, text=True, timeout=120)
    record(results, "promotion is refused while the main databases still answer", refused.returncode != 0
           and sql("app2", "iam-db", "SELECT pg_is_in_recovery()") == "t")
    with Prober() as prober:
        time.sleep(2)
        run("docker", "kill", f"{PREFIX}-db")
        at = time.monotonic()
        time.sleep(5)
        print(node("app2", "sh", "/srv/accesslobby/code/infra/production/promote-standby.sh"), flush=True)

        def repoint(name):
            write_env(name, "app", app_env(name, NODES["app2"], saved))
            compose(name, "app", "up", "-d", timeout=900)
        together(lambda: repoint("app1"), lambda: repoint("app2"))
        for name in ("app1", "app2"):
            wait(lambda: healthy(name), 240, f"{name} on the promoted databases")
        took = time.monotonic() - at
        time.sleep(8)
    record(results, "server 3 is lost: the live copy takes over with everything in it",
           still_signed_in(person) and still_signed_in(sign_in()) and sql("app2", "iam-db", "SELECT count(*) FROM user_entity") == before,
           scripted_seconds=round(took), outage=prober.report())

    run("docker", "start", f"{PREFIX}-db")
    wait(lambda: "Server Version" in node("db", "docker", "info", check=False), 60, "server 3's engine")
    compose("db", "database", "down", "-v")
    write_env("db", "database", database_env("db", "standby", NODES["app2"], saved))
    compose("db", "database", "up", "-d", "--wait")
    record(results, "server 3 comes back as the live copy", all(
        sql("db", service, "SELECT pg_is_in_recovery()") == "t" and
        sql("app2", service, "SELECT count(*) FROM pg_stat_replication WHERE state='streaming'") == "1" for service in ("iam-db", "identity-db"))
        and sql("db", "iam-db", "SELECT count(*) FROM user_entity") == before)
    (STATE / "results.json").write_text(json.dumps(results, indent=2))
    return 0 if all(entry["passed"] for entry in results) else 1


def down():
    for name in (*NODES, "balancer"):
        run("docker", "rm", "-f", "-v", f"{PREFIX}-{name}", check=False)
        run("docker", "volume", "rm", f"{PREFIX}-{name}", check=False)
    run("docker", "network", "rm", NETWORK, check=False)
    shutil.rmtree(STATE, ignore_errors=True)


if __name__ == "__main__":
    if sys.argv[1:] not in (["up"], ["test"], ["down"]):
        raise SystemExit(__doc__)
    sys.exit({"up": up, "test": test, "down": down}[sys.argv[1]]())
