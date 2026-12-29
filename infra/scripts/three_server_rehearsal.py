#!/usr/bin/env python3
"""Rehearse three-server production on one computer (HOST-002).

Each "server" is its own Docker engine with its own address on one private
network, so the real Compose files run unchanged, port publishing included.
HAProxy stands in for the load balancer. It passes HTTPS on untouched, as the
real one will, to Traefik on servers 1 and 2, which ends it with a throwaway
certificate. Not rehearsed: OVH's load balancer, Cloudflare and Dokploy.

    three_server_rehearsal.py up     build the three servers (image variables below)
    three_server_rehearsal.py test   lose each server in turn and measure
    three_server_rehearsal.py down   remove everything this script made

`up databases` and `test databases` leave the applications out: a few minutes
instead of about fifteen, and only DATABASE_IMAGE.

Needs DATABASE_IMAGE, IAM_IMAGE, API_IMAGE, WEB_IMAGE and IAM_GATEWAY_IMAGE as
images in the local Docker engine, about 12 GB of memory and root for the test
addresses.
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
import zlib
from urllib.parse import parse_qs, urlencode, urlsplit

for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"):
    os.environ.pop(name, None)
ROOT = pathlib.Path(__file__).resolve().parents[2]
STATE = pathlib.Path(os.environ.get("REHEARSAL_STATE", "/tmp/accesslobby-three-servers"))
PREFIX = "alr3"
NETWORK, SUBNET = f"{PREFIX}-private", "10.77.0.0/24"
NODES = {"app1": "10.77.0.11", "app2": "10.77.0.12", "db": "10.77.0.13"}
SERVERS = {"app1": "server-1", "app2": "server-2", "db": "server-3"}
SERVICES = {"iam-db": ("keycloak", "keycloak"), "identity-db": ("accesslobby", "accesslobby")}
BALANCER = "10.77.0.20"
# Stands in for the storage in another region, for the database archive.
STORAGE = "10.77.0.21"
STORAGE_IMAGE = "rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134"
# The version Dokploy 0.31.13 puts on each server.
TRAEFIK = "traefik:v3.8.0"
APP, ACCOUNTS, API = "app.accesslobby.test", "accounts.accesslobby.test", "api.accesslobby.test"
ISSUER = f"https://{ACCOUNTS}/realms/accesslobby-first-party"
IMAGES = ("DATABASE_IMAGE", "IAM_IMAGE", "API_IMAGE", "WEB_IMAGE", "IAM_GATEWAY_IMAGE")
APPLICATIONS = ("node-health", "web", "api", "activation-worker", "description-writer", "mail-worker", "iam-gateway", "iam")
USER, PASSWORD = "rehearsal@example.test", "rehearsal-only-long-password"


def pinned(file, name):
    """A public image as the Compose file pins it."""
    return next(line.split("image: ", 1)[1].strip() for line in (ROOT / file).read_text().splitlines() if f"image: {name}" in line)


VOTER, ROUTE = pinned("compose.production-voter.yaml", "quay.io/"), pinned("compose.production-app.yaml", "haproxy:")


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


def server_env(name, saved):
    return {**saved, "NODE_NAME": SERVERS[name], "NODE_PRIVATE_IP": NODES[name],
            **{f"SERVER_{server[-1]}_PRIVATE_IP": NODES[node] for node, server in SERVERS.items()}}


def certificates():
    tls = STATE / "tls"
    run("bash", str(ROOT / "infra/production/make-private-certificates.sh"), str(tls), ACCOUNTS)
    run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={APP}", "-days", "2",
        "-CA", str(tls / "ca.crt"), "-CAkey", str(tls / "ca.key"), "-addext", "basicConstraints=critical,CA:FALSE",
        "-addext", "subjectAltName=" + ",".join(f"DNS:{host}" for host in (APP, ACCOUNTS, API)),
        "-keyout", str(tls / "balancer.key"), "-out", str(tls / "balancer.crt"))


def haproxy():
    """The load balancer of the runbook's section 4: TCP, the PROXY protocol, and a health check on another port."""
    return "\n".join([
        "global", "  log stdout format raw local0", "defaults", "  mode tcp", "  timeout connect 3s", "  timeout client 60s",
        "  timeout server 60s", "  timeout check 4s", "  option redispatch",
        "frontend public", "  bind :443", "  default_backend servers",
        "backend servers", "  balance roundrobin", "  option httpchk GET /health",
        *(f"  server {name} {NODES[name]}:443 send-proxy-v2 check port 8081 inter 5s fall 2 rise 2 on-marked-down shutdown-sessions"
          for name in ("app1", "app2"))]) + "\n"


def traefik(name):
    """What Dokploy's Traefik does on a real server, with the runbook's change for the load balancer."""
    folder = STATE / f"traefik-{name}"
    folder.mkdir()
    (folder / "traefik.yml").write_text(json.dumps({
        "entryPoints": {"websecure": {"address": ":443", "http": {"tls": {}}, "proxyProtocol": {"trustedIPs": [SUBNET]}}},
        "providers": {"file": {"filename": "/etc/traefik/dynamic.yml"}}, "accessLog": {"format": "json"}}))
    ports = {APP: 3000, ACCOUNTS: 8080, API: 3001}
    (folder / "dynamic.yml").write_text(json.dumps({
        "http": {"routers": {host.split(".")[0]: {"rule": f"Host(`{host}`)", "service": host.split(".")[0]} for host in ports},
                 "services": {host.split(".")[0]: {"loadBalancer": {"servers": [{"url": f"http://{NODES[name]}:{port}"}]}} for host, port in ports.items()}},
        "tls": {"certificates": [{"certFile": "/etc/traefik/origin.crt", "keyFile": "/etc/traefik/origin.key"}]}}))
    for kind in ("crt", "key"):
        shutil.copy(STATE / f"tls/balancer.{kind}", folder / f"origin.{kind}")
    copy_in(name, folder, "/srv/traefik")
    node(name, "docker", "run", "-d", "--name", "traefik", "--restart", "always", "-p", "443:443", "-v", "/srv/traefik:/etc/traefik:ro", TRAEFIK)


def storage(saved):
    run("docker", "run", "-d", "--name", f"{PREFIX}-storage", "--network", NETWORK, "--ip", STORAGE, "--entrypoint", "sh", STORAGE_IMAGE, "-c",
        f"mkdir -p /data/archive && exec rclone serve s3 /data --addr :9000 --auth-key {saved['ARCHIVE_S3_KEY_ID']},{saved['ARCHIVE_S3_SECRET']}")


def start_nodes(images, databases_only):
    run("docker", "network", "create", "--subnet", SUBNET, NETWORK)
    for name, address in NODES.items():
        run("docker", "run", "-d", "--privileged", "--name", f"{PREFIX}-{name}", "--hostname", name, "--network", NETWORK,
            "--ip", address, "-v", f"{PREFIX}-{name}:/var/lib/docker", "-e", "DOCKER_TLS_CERTDIR=", "docker:29-dind")

    def prepare(name):
        wait(lambda: node(name, "docker", "info", check=False).count("Server Version") == 1, 60, f"{name} engine")
        wanted = [images["DATABASE_IMAGE"], VOTER, *([] if name == "db" else [ROUTE]),
                  *([] if databases_only or name == "db" else [TRAEFIK, *(image for key, image in images.items() if key != "DATABASE_IMAGE")])]
        # Loaded by tag: a digest does not survive docker save.
        tags = [image.split("@")[0] for image in wanted]
        subprocess.run(f"docker save {' '.join(tags)} | docker exec -i {PREFIX}-{name} docker load", shell=True,
                       check=True, capture_output=True, timeout=600)
        node(name, "mkdir", "-p", "/srv/accesslobby/code/infra", "/srv/accesslobby/files/keycloak-import")
        for file in ("compose.production-app.yaml", "compose.production-database.yaml", "compose.production-voter.yaml", "infra/production", "infra/keycloak"):
            copy_in(name, ROOT / file, f"/srv/accesslobby/code/{file}")
        for file, image in (("voter", VOTER), ("app", ROUTE)):
            node(name, "sed", "-i", f"s#{image}#{image.split('@')[0]}#", f"/srv/accesslobby/code/compose.production-{file}.yaml")
        node(name, "mkdir", "/srv/accesslobby/files/private-tls")
        # On real servers each Dokploy service has a folder of its own.
        for folder in {"app1": ["application"], "app2": ["application", "database"], "db": ["database"]}[name] + ["voter"]:
            copy_in(name, f"{STATE}/tls/{folder}/.", "/srv/accesslobby/files/private-tls/")
        copy_in(name, STATE / "realm.json", "/srv/accesslobby/files/keycloak-import/accesslobby-first-party-realm.json")
        copy_in(name, STATE / "rehearsal.yaml", "/srv/accesslobby/rehearsal.yaml")
    together(*(lambda name=name: prepare(name) for name in NODES))


def wait(ready, seconds, what):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        with contextlib.suppress(Exception, SystemExit):
            if ready():
                return
        time.sleep(1)
    raise SystemExit(f"timed out waiting for {what}")


def up(databases_only):
    images = {name: os.environ.get(name, "none") if databases_only and name != "DATABASE_IMAGE" else os.environ[name] for name in IMAGES}
    if STATE.exists():
        raise SystemExit(f"{STATE} exists: run down first")
    STATE.mkdir(mode=0o700)
    certificates()
    generated = ROOT / "infra/keycloak/generated/accesslobby-first-party-realm.json"
    subprocess.run([sys.executable, str(ROOT / "infra/scripts/render-realm.py")], check=True, capture_output=True,
                   env={**os.environ, "WEB_BASE_URL": f"https://{APP}", "API_PUBLIC_ORIGIN": f"https://{API}"})
    shutil.move(generated, STATE / "realm.json")
    # Where Traefik on the same server finds the three public services.
    (STATE / "rehearsal.yaml").write_text(json.dumps({"services": {
        name: {"ports": ["${NODE_PRIVATE_IP}:%d:%d" % (port, port)], "networks": ["edge"]}
        for name, port in (("web", 3000), ("api", 3001), ("iam-gateway", 8080))}, "networks": {"edge": {}}}))
    saved = {**images, "GIT_SHA": "0" * 40, "WEB_BASE_URL": f"https://{APP}", "IAM_PUBLIC_ORIGIN": f"https://{ACCOUNTS}", "IAM_PUBLIC_HOST": ACCOUNTS,
             "OIDC_ISSUER": ISSUER, "ALLOWED_CLIENT_IDS": "accesslobby-web", "IAM_ADMIN_USERNAME": "rehearsal-admin",
             **{key: secrets.token_hex(32) for key in ("IAM_DB_PASSWORD", "IDENTITY_DB_PASSWORD", "IAM_ADMIN_PASSWORD",
                "API_DATABASE_PASSWORD", "ACTIVATION_WORKER_SECRET", "REPLICATION_PASSWORD")},
             "SESSION_SECRET": secrets.token_urlsafe(32),
             "ARCHIVE_S3_PREFIX": "archive/rehearsal", "ARCHIVE_S3_ENDPOINT": f"http://{STORAGE}:9000", "ARCHIVE_S3_REGION": "rehearsal",
             "ARCHIVE_CHECK_SECONDS": 5, **{key: secrets.token_hex(size) for key, size in (
                 ("ARCHIVE_S3_KEY_ID", 10), ("ARCHIVE_S3_SECRET", 20), ("ARCHIVE_ENCRYPTION_KEY", 32))}}
    (STATE / "saved.json").write_text(json.dumps(saved))
    start_nodes(images, databases_only)
    storage(saved)
    (STATE / "haproxy.cfg").write_text(haproxy())
    run("docker", "create", "--name", f"{PREFIX}-balancer", "--user", "0", "--network", NETWORK, "--ip", BALANCER,
        "haproxy:3.2-alpine")
    run("docker", "cp", str(STATE / "haproxy.cfg"), f"{PREFIX}-balancer:/usr/local/etc/haproxy/haproxy.cfg")
    run("docker", "start", f"{PREFIX}-balancer")
    started = time.monotonic()
    for name in NODES:
        for kind in ("voter", "database", "app"):
            write_env(name, kind, server_env(name, saved))
    together(*(lambda name=name: compose(name, "voter", "up", "-d", "--wait") for name in NODES))
    # Whichever starts first becomes the main database: server 3, as in the runbook.
    for name in ("db", "app2"):
        compose(name, "database", "up", "-d", "--wait")
    wait(lambda: settled("db", "app2"), 60, "both copies")
    print(f"databases ready after {time.monotonic() - started:.0f} s", flush=True)
    if databases_only:
        return together(*(lambda name=name: compose(name, "app", "up", "-d", "--wait", "database-route") for name in ("app1", "app2")))
    # One application server at a time, as on the real servers.
    for name in ("app1", "app2"):
        traefik(name)
        compose(name, "app", "up", "-d", timeout=900)
        wait(lambda: healthy(name), 120, f"{name} health")
        print(f"{name} serves after {time.monotonic() - started:.0f} s", flush=True)
    kcadm = "/opt/keycloak/bin/kcadm.sh"
    script = f"""{kcadm} config credentials --config /tmp/k --server http://localhost:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"
{kcadm} create users --config /tmp/k -r accesslobby-first-party -s username={USER} -s enabled=true -s emailVerified=true -s email={USER} -s firstName=Re -s lastName=Hearsal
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


def open_sign_in():
    """A person with the sign-in form in front of them."""
    _, person = browser()
    _, html = person.follow(f"https://{APP}/auth/login?" + urlencode({"returnTo": "/identity"}))
    return person, sign_in_form(html)


def sign_in_form(html):
    import sign_in_journey as journey
    return next((form["action"] for form in journey.Forms(html).forms if form["id"] == "kc-form-login"), None)


def send_password(person, action):
    """A step that expired shows a new form with a message, and a person fills in that one."""
    for _ in range(2):
        url, html = person.follow(action, {"username": USER, "password": PASSWORD, "credentialId": ""})
        if urlsplit(url).netloc == APP:
            return person
        action = sign_in_form(html)
    raise SystemExit("sign-in did not finish")


def sign_in():
    return send_password(*open_sign_in())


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


def sql(name, service, statement, **options):
    user, database = SERVICES[service]
    return compose(name, "database", "exec", "-T", service, "psql", "-U", user, "-d", database, "-qAtc", statement, **options).strip()


def patronictl(name, service, *arguments, **options):
    return compose(name, "database", "exec", "-T", "-u", "postgres", service, "patronictl", "-c", "/opt/accesslobby/patroni.yml",
                   *arguments, **options)


def settled(main, copy):
    """Both databases have their main copy on one server and a complete live copy on the other."""
    for service in SERVICES:
        members = {member["Member"]: (member["Role"], member["State"]) for member in json.loads(patronictl(main, service, "list", "-f", "json"))}
        if members != {SERVERS[main]: ("Leader", "running"), SERVERS[copy]: ("Sync Standby", "streaming")}:
            return False
    return True


def hand_over(main, copy):
    """The planned way to move the main databases to the other server."""
    for service in SERVICES:
        patronictl(main, service, "switchover", service, "--leader", SERVERS[main], "--candidate", SERVERS[copy], "--force")
    wait(lambda: settled(copy, main), 90, f"{copy} as the main databases")


class Writer:
    """Saves numbered rows through both application servers' own route, and keeps which ones it was told are saved."""
    LOOP = """n=0; while [ ! -e /tmp/stop ]; do n=$((n+1)); a=$(date +%s.%N)
if timeout 5 psql -qAtc "INSERT INTO rehearsal VALUES ('$RUN',$n)" 2>/dev/null; then echo "saved $n $a $(date +%s.%N)"; else echo "failed $n $a $(date +%s.%N)"; sleep 0.2; fi; done"""

    def __init__(self, *names):
        self.names, self.run = names, secrets.token_hex(4)

    def __enter__(self):
        saved = json.loads((STATE / "saved.json").read_text())
        for name in self.names:
            node(name, "docker", "run", "-d", "--name", f"writer-{self.run}", "--network", "app_backend", "--entrypoint", "bash",
                 "-e", f"RUN={self.run}-{name}", "-e", "PGPASSWORD=" + saved["IDENTITY_DB_PASSWORD"], "-e", "PGCONNECT_TIMEOUT=3",
                 "-e", "PGHOST=identity-db", "-e", "PGPORT=5433", "-e", "PGUSER=accesslobby", "-e", "PGDATABASE=accesslobby",
                 "-e", "PGSSLMODE=require", saved["DATABASE_IMAGE"].split("@")[0], "-c", self.LOOP)
        time.sleep(3)
        return self

    def __exit__(self, *_):
        time.sleep(3)
        self.told = {}
        for name in self.names:
            node(name, "docker", "exec", f"writer-{self.run}", "touch", "/tmp/stop")
            node(name, "docker", "wait", f"writer-{self.run}")
            lines = [line.split() for line in node(name, "docker", "logs", f"writer-{self.run}").splitlines()]
            self.told[f"{self.run}-{name}"] = [(int(n), float(begin), float(end)) for state, n, begin, end in lines if state == "saved"]
            node(name, "docker", "rm", f"writer-{self.run}")

    def report(self, main):
        """Rows told saved but missing now, and the longest time without a saved row on any server."""
        missing, pause, count = 0, 0.0, 0
        for run_name, rows in self.told.items():
            kept = set(sql(main, "identity-db", f"SELECT n FROM rehearsal WHERE run='{run_name}'").split())
            missing += sum(str(n) not in kept for n, _, _ in rows)
            pause = max([pause, *(after[2] - before[2] for before, after in zip(rows, rows[1:]))])
            count += len(rows)
        return {"saved": count, "lost": missing, "longest_pause_seconds": round(pause, 1)}


def visitors_seen():
    """The servers whose Traefik logged visitors, all of them with an address other than the balancer's."""
    seen = {}
    for name in ("app1", "app2"):
        lines = [json.loads(line) for line in node(name, "docker", "logs", "traefik").splitlines() if '"ClientHost"' in line]
        seen[name] = {line["ClientHost"] for line in lines}
    return {name for name, hosts in seen.items() if hosts and BALANCER not in hosts}


def cluster_size(name):
    metrics = compose(name, "app", "exec", "-T", "iam", "bash", "-c",
                      "exec 3<>/dev/tcp/127.0.0.1/9000; printf 'GET /metrics HTTP/1.0\\r\\n\\r\\n' >&3; cat <&3")
    return max((int(float(line.rsplit(" ", 1)[1])) for line in metrics.splitlines()
                if line.startswith("vendor_cluster_size") or line.startswith("vendor_cache_manager_default_cluster_size")), default=0)


# What Dokploy 0.31.13 runs for a scheduled backup and for a restore, word for word inside the container.
BACKUP = 'set -o pipefail; pg_dump -Fc --no-acl --no-owner -h localhost -U "$DB_USER" --no-password "$DB_NAME" | gzip'
RESTORE = 'pg_restore -U "$DB_USER" -d "$DB_NAME" -O --clean --if-exists'


def in_database(name, service, script, data=None):
    user, database = SERVICES[service]
    result = subprocess.run(["docker", "exec", "-i", f"{PREFIX}-{name}", "docker", "exec", "-e", f"DB_NAME={database}", "-e", f"DB_USER={user}",
                             "-i", f"database-{service}-1", "bash", "-c", script], input=data, capture_output=True, timeout=600)
    if result.returncode:
        raise SystemExit(f"{service} on {name}: {result.stderr.decode()[-1000:]}")
    return result.stdout


def restore_beside(service, digits, data):
    """The runbook's way: Dokploy's own restore, into a new and empty database beside the one in use.
    A file that was cut short is unpacked as far as it goes, as `gunzip` does."""
    user, database = SERVICES[service]
    beside = f"{database}_at_{digits}"
    in_postgres(service, f'CREATE DATABASE "{beside}" TEMPLATE template0')
    result = subprocess.run(["docker", "exec", "-i", f"{PREFIX}-db", "docker", "exec", "-e", f"DB_NAME={beside}", "-e", f"DB_USER={user}",
                             "-i", f"database-{service}-1", "bash", "-c", RESTORE], input=zlib.decompressobj(31).decompress(data),
                            capture_output=True, timeout=600)
    return beside, result.returncode


def in_postgres(service, statement, database="postgres"):
    return compose("db", "database", "exec", "-T", service, "psql", "-U", SERVICES[service][0], "-d", database, "-qAtc", statement).strip()


def tables(service, database=None):
    return in_postgres(service, "SELECT string_agg(schemaname || '.' || tablename, ' ' ORDER BY schemaname, tablename) FROM pg_tables "
                       "WHERE schemaname NOT IN ('pg_catalog', 'information_schema')", database or SERVICES[service][1])


def test_restore(results):
    """Restore the backup of an older release, a file that was cut short and the wrong file, for both databases and without the archive."""
    count = "SELECT count(*) FROM restored_people WHERE active"
    for service in SERVICES:
        sql("db", service, "CREATE TABLE restored_people (id int PRIMARY KEY, active boolean, note text); "
            "INSERT INTO restored_people SELECT n, true, md5(n::text) FROM generate_series(1, 20000) n; CREATE TABLE only_in_%s ()" % service[:3])
    wait(lambda: sql("app2", "identity-db", count) == "20000", 30, "the live copy")
    older = {service: tables(service) for service in SERVICES}
    backups = {service: in_database("app2", service, BACKUP) for service in SERVICES}
    for service in SERVICES:
        # A newer release's table points at an older one, and then everybody is lost.
        sql("db", service, "CREATE TABLE newer_release (id int REFERENCES restored_people); INSERT INTO newer_release VALUES (1); "
            "UPDATE restored_people SET active = false")

    outcomes = {}
    for service, other in (("iam-db", "identity-db"), ("identity-db", "iam-db")):
        cut, cut_code = restore_beside(service, "1", backups[service][:len(backups[service]) * 9 // 10])
        wrong, wrong_code = restore_beside(service, "2", backups[other])
        outcomes[service] = {"cut_file": cut_code, "wrong_file": wrong_code,
                             "wrong_file_seen": f"\nonly_in_{service[:3]} none 0" in archive("db", service, "compare", wrong, ARCHIVE_S3_PREFIX="")[1],
                             "in_use_untouched": sql("db", service, "SELECT count(*) FROM restored_people") == "20000"}
        for database in (cut, wrong):
            archive("db", service, "drop", database, ARCHIVE_S3_PREFIX="")
    record(results, "a cut backup file fails and the wrong file is seen, and neither touches the database in use",
           all(seen["cut_file"] and seen["wrong_file_seen"] and seen["in_use_untouched"] for seen in outcomes.values()), **outcomes)

    good = True
    for service in SERVICES:
        beside, code = restore_beside(service, "3", backups[service])
        good &= code == 0 and tables(service, beside) == older[service]
        former = archive("db", service, "use", beside, ARCHIVE_S3_PREFIX="")[1].split(" is kept as ")[1].split(":")[0]
        good &= sql("db", service, count) == "20000"
        wait(lambda: sql("app2", service, count) == "20000", 30, "the live copy after the swap")
        restored = archive("db", service, "use", former, ARCHIVE_S3_PREFIX="")[1].split(" is kept as ")[1].split(":")[0]
        good &= sql("db", service, count) == "0"
        archive("db", service, "drop", restored, ARCHIVE_S3_PREFIX="")
        sql("db", service, "DROP TABLE newer_release, restored_people, only_in_%s" % service[:3])
    record(results, "an older release's backup is complete beside the database in use, and the swap works without the archive and can be undone", good)


def test_backup(results):
    """Back up on the live copy, damage both databases, and put them back."""
    sign_in()
    backups = {service: in_database("app2", service, BACKUP) for service in SERVICES}
    people = {"iam-db": "SELECT count(*) FROM user_entity", "identity-db": "SELECT count(*) FROM persons WHERE status = 'active'"}
    before = {service: sql("db", service, statement) for service, statement in people.items()}
    record(results, "a backup is taken on the live copy, the way Dokploy does it", all(len(data) > 10_000 for data in backups.values()),
           bytes={service: len(data) for service, data in backups.items()})

    # Both application servers stop, as the runbook says. Only their route to the databases stays.
    for name in ("app1", "app2"):
        compose(name, "app", "stop", *APPLICATIONS)
    sql("db", "iam-db", "DELETE FROM user_role_mapping; DELETE FROM credential; DROP TABLE user_attribute CASCADE")
    # A newer release was installed since the backup: restoring over this database would bring nobody back.
    sql("db", "identity-db", "CREATE TABLE newer_release (person uuid REFERENCES persons); UPDATE persons SET status = 'suspended'")
    started = time.monotonic()
    for service, data in backups.items():
        beside, code = restore_beside(service, time.strftime("%Y%m%d%H%M%S", time.gmtime()), data)
        if code:
            raise SystemExit(f"{service}: the backup could not be restored")
        archive("db", service, "use", beside, ARCHIVE_S3_PREFIX="")
    restored = time.monotonic() - started
    # A backup holds no permissions. The release's own migration job gives them back.
    for name in ("app1", "app2"):
        compose(name, "app", "up", "-d", "--force-recreate", timeout=900)
        wait(lambda: healthy(name), 240, f"{name} after the restore")
    time.sleep(12)
    after = {service: sql("db", service, statement) for service, statement in people.items()}
    record(results, "both databases are damaged and come back from the backup: a person signs in again",
           after == before and settled("db", "app2") and still_signed_in(sign_in()), people=after, restore_seconds=round(restored, 1),
           all_seconds=round(time.monotonic() - started))


def archive(name, service, *arguments, check=True, **environment):
    """The archive's own command, as a person runs it in the container. Gives the exit code and all it said."""
    options = [part for key, value in environment.items() for part in ("-e", f"{key}={value}")]
    result = subprocess.run(["docker", "exec", f"{PREFIX}-{name}", "docker", "exec", *options, f"database-{service}-1",
                             "archive", *arguments], capture_output=True, text=True, timeout=600)
    said = result.stdout + result.stderr
    if check and result.returncode:
        raise SystemExit(f"archive {arguments} for {service} on {name}: {said[-2000:]}")
    return result.returncode, said


def minute(at):
    return time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(at))


def second_database(service, at):
    return f"{SERVICES[service][1]}_at_" + ("latest" if at == "latest" else time.strftime("%Y%m%d%H%M%S", time.gmtime(at)))


def rows_in(name, database):
    answer = compose(name, "database", "exec", "-T", "identity-db", "psql", "-U", "accesslobby", "-d", database, "-qAtc", "SELECT run, n FROM rehearsal")
    return {tuple(line.split("|")) for line in answer.split()}


def test_archive(results):
    """Go back to chosen minutes on both sides of a takeover, use one, and undo that."""
    sql("db", "identity-db", "CREATE TABLE IF NOT EXISTS rehearsal (run text, n int, PRIMARY KEY (run, n)); CREATE TABLE a_second (n int)")
    for service in SERVICES:
        wait(lambda: "full copies: 0" not in archive("db", service, "status")[1], 120, f"the first full copy of {service}")
    record(results, "each database makes its first full copy by itself", True)

    with Writer("app1", "app2") as writer:
        time.sleep(12)
        before = int(time.time())
        time.sleep(5)
        run("docker", "kill", f"{PREFIX}-db")
        wait(lambda: all(sql("app2", service, "SELECT pg_is_in_recovery()") == "f" for service in SERVICES), 90, "the takeover")
        time.sleep(15)
        after = int(time.time())
        time.sleep(5)
    run("docker", "start", f"{PREFIX}-db")
    wait(lambda: settled("app2", "db"), 180, "server 3 as the live copy")
    everything = rows_in("app2", "accesslobby")
    sql("app2", "identity-db", "DELETE FROM rehearsal WHERE n % 2 = 0; CREATE TABLE made_later (n int)")
    damaged = rows_in("app2", "accesslobby")

    for name, at in (("before a takeover", before), ("after a takeover", after)):
        started = time.monotonic()
        said = {service: archive("app2", service, "back", minute(at))[1] for service in SERVICES}
        took = round(time.monotonic() - started, 1)
        found = rows_in("app2", second_database("identity-db", at))
        told = [(run_name, str(n), begin, end) for run_name, rows in writer.told.items() for n, begin, end in rows]
        lost = sum((run_name, n) not in found for run_name, n, _, end in told if end < at)
        later = sum((run_name, n) in found for run_name, n, begin, _ in told if begin >= at)
        record(results, f"both databases go back to a second {name}, beside the live ones", not lost and not later and len(found) > 50
               and rows_in("app2", "accesslobby") == damaged and "rehearsal" in said["identity-db"], rows=len(found), missing=lost, too_new=later, seconds_for_both=took)

    chosen = second_database("identity-db", after)
    expected = rows_in("app2", chosen)
    user = threading.Thread(target=sql, args=("app2", "identity-db", "SELECT pg_sleep(8)"))
    user.start()
    time.sleep(3)
    busy = archive("app2", "identity-db", "use", chosen, check=False)[0]
    user.join()
    old = archive("app2", "identity-db", "use", chosen)[1].split(" is kept as ")[1].split(":")[0]
    wait(lambda: rows_in("db", "accesslobby") == expected, 30, "the live copy")
    switched = rows_in("app2", "accesslobby") == expected and not sql("app2", "identity-db", "SELECT to_regclass('made_later')")
    newer = archive("app2", "identity-db", "use", old)[1].split(" is kept as ")[1].split(":")[0]
    undone = damaged <= rows_in("app2", "accesslobby") and sql("app2", "identity-db", "SELECT to_regclass('made_later')") == "made_later"
    archive("app2", "identity-db", "drop", newer)
    record(results, "it becomes the live database on both servers, not while the application uses it, and that can be undone", busy and switched and undone)


def test_archive_in_trouble(results):
    """Wrong orders, storage that is away for a while or for too long, and the loss of every server."""
    refused = []
    for reason, arguments, environment in (
            ("not happened yet", ("back", minute(time.time() + 3600)), {}),
            ("no full copy is older", ("back", minute(time.time() - 86400)), {}),
            ("write the minute as", ("back", "2026-12-24 21:05"), {}),
            ("Is the encryption key", ("back", "latest"), {"ARCHIVE_ENCRYPTION_KEY": "0" * 64}),
            ("only databases made here", ("drop", "accesslobby"), {})):
        code, said = archive("app2", "identity-db", *arguments, check=False, **environment)
        refused.append(code and reason in said)
    wrong_server = archive("db", "identity-db", "back", "latest", check=False)[0]
    left = sql("app2", "identity-db", "SELECT count(*) FROM pg_database WHERE datname LIKE '%latest'")
    record(results, "a wrong minute, key, server or name is refused and leaves nothing behind", all(refused) and wrong_server and left == "0")

    # The storage is away: saving goes on, and everything is sent once it is back.
    with Writer("app1", "app2") as writer:
        run("docker", "stop", f"{PREFIX}-storage")
        for _ in range(3):
            sql("app2", "identity-db", "SELECT pg_switch_wal()")
            time.sleep(4)
        said = archive("app2", "identity-db", "status")[1]
        waiting = "waiting: 0" not in said and "THE STORAGE DOES NOT ANSWER" in said
        run("docker", "start", f"{PREFIX}-storage")
    wait(lambda: "waiting: 0" in archive("app2", "identity-db", "status")[1], 180, "the storage to catch up")
    facts = writer.report("app2")
    record(results, "the storage is away: saving goes on and the storage catches up", waiting and not facts["lost"], **facts)

    # Too long away: rather a hole than a full disk, and a new full copy ends the hole.
    copies = archive("app2", "identity-db", "status")[1].split("|")[0]
    archive("app2", "identity-db", "push", "pg_wal/000000010000000000000099", ARCHIVE_MOST_WAITING="-1", ARCHIVE_S3_ENDPOINT="http://127.0.0.1:1")
    wait(lambda: "HOLE" not in (said := archive("app2", "identity-db", "status")[1]) and said.split("|")[0] != copies, 120, "a new full copy")
    record(results, "storage away for too long: the database goes on, and a new full copy closes the hole", True)

    # Everything is lost. New databases, and the last stored change of the old ones.
    for service in SERVICES:
        sql("app2", service, "SELECT pg_switch_wal()")
    last = rows_in("app2", "accesslobby")
    for service in SERVICES:
        wait(lambda: "waiting: 0" in archive("app2", service, "status")[1], 60, "the last change to be stored")
    number = {service: compose("app2", "database", "exec", "-T", "-u", "postgres", service, "sh", "-c",
              "pg_controldata -D /var/lib/postgresql/data/main | sed -n 's/^Database system identifier: *//p'").strip() for service in SERVICES}
    for name, kinds in (("app2", ("database", "voter")), ("db", ("database", "voter")), ("app1", ("voter",))):
        for kind in kinds:
            compose(name, kind, "down", "-v")
    together(*(lambda name=name: compose(name, "voter", "up", "-d", "--wait") for name in NODES))
    for name in ("db", "app2"):
        compose(name, "database", "up", "-d", "--wait")
    wait(lambda: settled("db", "app2"), 60, "both new copies")
    started = time.monotonic()
    for service in SERVICES:
        archive("db", service, "back", "latest", ARCHIVE_CLUSTER=number[service])
        archive("db", service, "use", second_database(service, "latest"))
    record(results, "every server is lost: new databases take over the last stored change of the old ones", rows_in("db", "accesslobby") == last
           and sql("db", "iam-db", "SELECT current_database()") == "keycloak", rows=len(last), seconds=round(time.monotonic() - started, 1))


def restore_record(*arguments, record=None):
    """The command of the recovery runbook, as an administrator runs it in the API's container."""
    return node("app1", "docker", "exec", *(["-i"] if record else []), "app-api-1", "node", "/app/apps/api/dist/restore-record-cli.js", *arguments, stdin=record)


def test_go_back(results):
    """An account is damaged by mistake, and both databases go back to the second before it. What two people stopped since then is stopped again."""
    for service in SERVICES:
        wait(lambda: "full copies: 0" not in archive("db", service, "status")[1], 120, f"the first full copy of {service}")
    operator, suspended, leaving = (sql("db", "identity-db", "INSERT INTO persons(id,status) VALUES (gen_random_uuid(),'active') RETURNING id") for _ in range(3))
    sql("db", "identity-db", f"INSERT INTO platform_operator_roles(person_id,role,grant_reference) VALUES ('{operator}','identity_operator','rehearsal')")
    time.sleep(2)
    good = int(time.time())
    time.sleep(2)
    password = f"FROM credential WHERE user_id IN (SELECT id FROM user_entity WHERE username = '{USER}')"
    sql("db", "iam-db", "DELETE " + password)
    sql("db", "identity-db", f"""CREATE TABLE made_later (n int);
        UPDATE persons SET status='suspended',status_version=1,status_change_reference='rehearsal',status_changed_by='{operator}' WHERE id='{suspended}';
        INSERT INTO account_deletion_requests(id,person_id,status) VALUES (gen_random_uuid(),'{leaving}','requested')""")
    broken = sql("db", "iam-db", "SELECT count(*) " + password) == "0"
    stopped = f"""SELECT (SELECT status FROM persons WHERE id='{suspended}'),
        (SELECT count(*) FROM account_deletion_requests WHERE person_id='{leaving}' AND status='requested')"""
    started = time.monotonic()
    for service in SERVICES:
        archive("db", service, "back", minute(good))
    made = round(time.monotonic() - started, 1)
    # The door closes first, then the record is taken while the database still has its name.
    door = ("web", "iam-gateway")
    for name in ("app1", "app2"):
        compose(name, "app", "stop", *door)
    record_taken = restore_record("take")
    for name in ("app1", "app2"):
        compose(name, "app", "stop", *APPLICATIONS)
    for service in SERVICES:
        archive("db", service, "use", second_database(service, good))
    for name in ("app1", "app2"):
        compose(name, "app", "up", "-d", "--force-recreate", timeout=900)
        wait(lambda: healthy(name), 240, f"{name} after going back")
    for name in ("app1", "app2"):
        compose(name, "app", "stop", *door)
    forgotten = sql("db", "identity-db", stopped)
    who = ("--operator", operator, "--reference", "rehearsal")
    looked = json.loads(restore_record("check", *who, record=record_taken))["changes"]
    unchanged = sql("db", "identity-db", stopped) == forgotten
    applied = json.loads(restore_record("apply", *who, record=record_taken))
    again = json.loads(restore_record("apply", *who, record=record_taken))["changes"]
    for name in ("app1", "app2"):
        compose(name, "app", "start", *door)
        wait(lambda: healthy(name), 120, f"{name} open again")
    time.sleep(12)
    record(results, "an account is damaged and both databases go back to the second before: the person signs in again", broken
           and settled("db", "app2") and still_signed_in(sign_in()) and not sql("db", "identity-db", "SELECT to_regclass('made_later')"),
           seconds_to_make=made, all_seconds=round(time.monotonic() - started))
    record(results, "what people stopped since that second is stopped again, on both servers", forgotten == "active|0" and unchanged
           and looked == applied["changes"] and not applied["needsAttention"] and not any(again.values())
           and all(sql(name, "identity-db", stopped) == "suspended|1" for name in ("db", "app2")),
           repeated={name: count for name, count in applied["changes"].items() if count})


def test_sign_in_during_takeover(results):
    """Server 3 is lost while one person has the sign-in form open and another starts from nothing."""
    waiting, action = open_sign_in()
    run("docker", "kill", f"{PREFIX}-db")
    started, took = time.monotonic(), {}

    def until_done(name, attempt):
        # As a person would: try, wait a moment, try again.
        while time.monotonic() - started < 120:
            with contextlib.suppress(Exception, SystemExit):
                if still_signed_in(attempt()):
                    took[name] = round(time.monotonic() - started, 1)
                    return
            time.sleep(1)
    together(lambda: until_done("form_already_open", lambda: send_password(waiting, action)), lambda: until_done("new_sign_in", sign_in))
    record(results, "server 3 is lost during a sign-in: the same form and a new one both work after the takeover", len(took) == 2,
           seconds_after_the_loss=took)
    run("docker", "start", f"{PREFIX}-db")
    wait(lambda: settled("app2", "db"), 180, "server 3 as the live copy")
    hand_over("app2", "db")


def record(results, name, passed, **facts):
    results.append({"check": name, "passed": bool(passed), **facts})
    print(json.dumps(results[-1]), flush=True)


def test_databases(results, visitors):
    """Lose, cut off and freeze the servers with the databases. Nobody helps: no step below repairs anything."""
    saved = json.loads((STATE / "saved.json").read_text())
    sql("db", "identity-db", "CREATE TABLE IF NOT EXISTS rehearsal (run text, n int, PRIMARY KEY (run, n))")
    wait(lambda: settled("db", "app2"), 60, "both copies")
    record(results, "both databases have a main copy on server 3 and a complete live copy on server 2", True)
    image = saved["DATABASE_IMAGE"].split("@")[0]
    plain = subprocess.run(["docker", "exec", f"{PREFIX}-app1", "docker", "run", "--rm", "--entrypoint", "psql", "-e", "PGPASSWORD=" + saved["IDENTITY_DB_PASSWORD"],
                            image, f"host={NODES['db']} port=5433 user=accesslobby dbname=accesslobby sslmode=disable",
                            "-c", "select 1"], capture_output=True, text=True, timeout=60)
    record(results, "the databases refuse an unencrypted connection", plain.returncode and "no encryption" in plain.stderr)
    stranger = """import ssl, urllib.request
for url, data in (("https://%s:2379/v3/kv/range", b'{"key":"Lw=="}'), ("https://%s:8433/switchover", b'{"leader":"server-3"}')):
    try:
        print(urllib.request.urlopen(url, data, timeout=5, context=ssl._create_unverified_context()).status)
    except Exception as error:
        print("refused", error)""" % (NODES["db"], NODES["db"])
    answers = node("app1", "docker", "run", "--rm", "--entrypoint", "python3", image, "-c", stranger).splitlines()
    record(results, "voters and databases take no orders without a certificate", [line.split()[0] for line in answers] == ["refused"] * 2)

    with (Prober() if visitors else contextlib.nullcontext()) as prober, Writer("app1", "app2") as writer:
        run("docker", "kill", f"{PREFIX}-db")
        wait(lambda: all(sql("app2", service, "SELECT pg_is_in_recovery()") == "f" for service in SERVICES), 90, "the takeover")
        time.sleep(15)
    facts = writer.report("app2")
    kept = still_signed_in(visitors) and still_signed_in(sign_in()) if visitors else True
    record(results, "server 3 is lost: the live copy takes over by itself", kept and not facts["lost"], **facts,
           **({"outage": prober.report()} if visitors else {}))

    run("docker", "start", f"{PREFIX}-db")
    wait(lambda: settled("app2", "db"), 180, "server 3 as the live copy")
    record(results, "server 3 returns as the live copy by itself", True)

    with Writer("app1", "app2") as writer:
        hand_over("app2", "db")
    facts = writer.report("db")
    record(results, "a planned move back to server 3", not facts["lost"], **facts)

    with Writer("app1", "app2") as writer:
        run("docker", "network", "disconnect", NETWORK, f"{PREFIX}-db")
        wait(lambda: all(sql("app2", service, "SELECT pg_is_in_recovery()") == "f" for service in SERVICES), 90, "the takeover")
        time.sleep(5)
        # Alone, the former main database must not take a single change.
        alone = [sql("db", service, "SELECT pg_is_in_recovery()", check=False, timeout=30) for service in SERVICES]
        time.sleep(5)
        run("docker", "network", "connect", "--ip", NODES["db"], NETWORK, f"{PREFIX}-db")
        wait(lambda: settled("app2", "db"), 180, "server 3 as the live copy")
    facts = writer.report("app2")
    record(results, "server 3 is cut off but still running: only one main database", "f" not in alone and not facts["lost"], **facts)

    hand_over("app2", "db")
    with Writer("app1", "app2") as writer:
        run("docker", "pause", f"{PREFIX}-db")
        wait(lambda: all(sql("app2", service, "SELECT pg_is_in_recovery()") == "f" for service in SERVICES), 90, "the takeover")
        time.sleep(5)
        run("docker", "unpause", f"{PREFIX}-db")
        wait(lambda: settled("app2", "db"), 180, "server 3 as the live copy")
    facts = writer.report("app2")
    record(results, "server 3 freezes, then wakes up believing it is still the main one", not facts["lost"], **facts)

    hand_over("app2", "db")
    with Writer("app1") as writer:
        run("docker", "kill", f"{PREFIX}-app2")
        time.sleep(25)
        run("docker", "start", f"{PREFIX}-app2")
        wait(lambda: settled("db", "app2"), 180, "server 2 as the live copy")
    facts = writer.report("db")
    record(results, "server 2 is lost and returns: the main databases go on", not facts["lost"], **facts)

    script = "/srv/accesslobby/code/infra/production/replace-voter.sh"
    early = subprocess.run(["docker", "exec", f"{PREFIX}-app1", "sh", script, "server-3"], capture_output=True, text=True, timeout=60)
    with Writer("app1", "app2") as writer:
        for kind in ("database", "voter"):
            compose("db", kind, "down", "-v")
        node("app1", "sh", script, "server-3")
        write_env("db", "voter", {**server_env("db", saved), "VOTER_STATE": "existing"})
        for kind in ("voter", "database"):
            compose("db", kind, "up", "-d", "--wait")
        wait(lambda: settled("app2", "db"), 180, "the rebuilt server 3 as the live copy")
    facts = writer.report("app2")
    record(results, "server 3 is rebuilt with empty disks and becomes the live copy", early.returncode == 1 and "still works" in early.stderr
           and not facts["lost"], **facts)

    before = sql("app2", "identity-db", "SELECT count(*) FROM rehearsal")
    together(*(lambda name=name: run("docker", "kill", f"{PREFIX}-{name}") for name in NODES))
    together(*(lambda name=name: run("docker", "start", f"{PREFIX}-{name}") for name in NODES))
    at = time.monotonic()
    wait(lambda: any(settled(*pair) for pair in (("db", "app2"), ("app2", "db"))), 180, "the databases after a full stop")
    took = time.monotonic() - at
    if visitors:
        wait(lambda: healthy("app1") and healthy("app2"), 400, "both servers after a full stop")
        time.sleep(8)
    record(results, "all three servers stop at once and return by themselves", sql("app2", "identity-db", "SELECT count(*) FROM rehearsal") == before
           and (not visitors or still_signed_in(sign_in())), databases_seconds=round(took), all_seconds=round(time.monotonic() - at))
    test_unfinished_save(results)


def test_unfinished_save(results):
    """A server without power never closes its connections. What it was saving must not stay locked."""
    saved, main = json.loads((STATE / "saved.json").read_text()), next(name for name in ("db", "app2") if sql(name, "identity-db", "SELECT pg_is_in_recovery()") == "f")
    sql(main, "identity-db", "CREATE TABLE half_saved (id int PRIMARY KEY, n int); INSERT INTO half_saved VALUES (1, 0)")
    node("app1", "docker", "run", "-d", "--name", "half-saved", "--network", "app_backend", "--entrypoint", "bash", "-e", "PGPASSWORD=" + saved["IDENTITY_DB_PASSWORD"],
         "-e", "PGHOST=identity-db", "-e", "PGPORT=5433", "-e", "PGUSER=accesslobby", "-e", "PGDATABASE=accesslobby", "-e", "PGSSLMODE=require",
         saved["DATABASE_IMAGE"].split("@")[0], "-c", "(echo 'BEGIN; UPDATE half_saved SET n = 1;'; sleep 600) | psql")

    def open_saves():
        return sql(main, "identity-db", "SELECT count(*) FROM pg_stat_activity WHERE state = 'idle in transaction' AND query LIKE '%half_saved SET%'")
    wait(lambda: open_saves() == "1", 30, "the unfinished save")
    # Killing the container would still close the connections. Without its network nothing leaves it.
    run("docker", "network", "disconnect", "-f", NETWORK, f"{PREFIX}-app1")
    at = time.monotonic()
    wait(lambda: open_saves() == "0", 90, "the database to let go of the unfinished save")
    took = round(time.monotonic() - at)
    sql(main, "identity-db", "UPDATE half_saved SET n = n + 2")
    result = sql(main, "identity-db", "SELECT n FROM half_saved")
    run("docker", "network", "connect", "--ip", NODES["app1"], NETWORK, f"{PREFIX}-app1")
    node("app1", "docker", "rm", "-f", "half-saved")
    sql(main, "identity-db", "DROP TABLE half_saved")
    record(results, "server 1 loses its network in the middle of a save: the save is undone and its rows are free again", result == "2", seconds=took)


def test(databases_only):
    results = []
    if databases_only:
        test_archive(results)
        test_archive_in_trouble(results)
        test_restore(results)
        test_databases(results, None)
    else:
        test_applications(results)
    (STATE / "results.json").write_text(json.dumps(results, indent=2))
    return 0 if all(entry["passed"] for entry in results) else 1


def test_applications(results):
    record(results, "both sign-in services form one cluster", cluster_size("app1") == cluster_size("app2") == 2)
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

    record(results, "each server's Traefik sees the visitor's address, not the balancer's", visitors_seen() == {"app1", "app2"})
    test_sign_in_during_takeover(results)
    test_backup(results)
    test_go_back(results)
    test_databases(results, sign_in())


def down():
    for name in (*NODES, "balancer", "storage"):
        run("docker", "rm", "-f", "-v", f"{PREFIX}-{name}", check=False)
        run("docker", "volume", "rm", f"{PREFIX}-{name}", check=False)
    run("docker", "network", "rm", NETWORK, check=False)
    shutil.rmtree(STATE, ignore_errors=True)


if __name__ == "__main__":
    command, only = sys.argv[1:2], sys.argv[2:]
    if command == ["down"] and not only:
        sys.exit(down())
    if command not in (["up"], ["test"]) or only not in ([], ["databases"]):
        raise SystemExit(__doc__)
    sys.exit({"up": up, "test": test}[command[0]](bool(only)))
