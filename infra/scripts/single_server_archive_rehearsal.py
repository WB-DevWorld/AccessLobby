#!/usr/bin/env python3
"""Rehearse the database archive on one server (HOST-005) with the real compose.dokploy.yaml.

    single_server_archive_rehearsal.py DATABASE_IMAGE

It starts only the two databases, as they run today, switches the archive on over
their data, goes back to a chosen second, survives a replaced release folder and
an absent storage, brings the last change back after the loss of everything, and
switches the archive off again. Everything it makes is removed at the end.
Test values only: it reads no real setting and reaches no real storage.
"""
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
PROJECT = "al-single"
STORAGE, WATCH = f"{PROJECT}-storage", f"{PROJECT}-watch"
# The same stand-in for the storage as three_server_rehearsal.py.
STORAGE_IMAGE = re.search(r'^STORAGE_IMAGE = "(.+)"$', (ROOT / "infra/scripts/three_server_rehearsal.py").read_text(), re.M)[1]
SERVICES = {"iam-db": "keycloak", "identity-db": "accesslobby"}


def run(*command, check=True, **options):
    result = subprocess.run(command, capture_output=True, text=True, timeout=600, **options)
    if check and result.returncode:
        raise SystemExit(f"{' '.join(command[:6])}: {(result.stdout + result.stderr)[-2000:]}")
    return result


class Server:
    def __init__(self, folder, image):
        self.folder, self.image, self.archive_on = folder, image, False
        needed = set(re.findall(r"\$\{([A-Z0-9_]+):\?", (ROOT / "compose.dokploy.yaml").read_text()))
        self.settings = {name: "0" * 64 for name in needed}
        self.archive_settings = {"DATABASE_IMAGE": image, "ARCHIVE_S3_PREFIX": "archive/rehearsal", "ARCHIVE_S3_ENDPOINT": f"http://{STORAGE}:9000",
                                 "ARCHIVE_S3_REGION": "rehearsal", "ARCHIVE_S3_KEY_ID": secrets.token_hex(10), "ARCHIVE_S3_SECRET": secrets.token_hex(20),
                                 "ARCHIVE_ENCRYPTION_KEY": secrets.token_hex(32), "ARCHIVE_CHECK_SECONDS": "3",
                                 "ARCHIVE_SIGNAL_URL": f"http://{WATCH}:9001/ping/rehearsal"}

    def release(self):
        """A new release replaces the folder, as Dokploy does. Containers that run on keep the old, empty one."""
        shutil.rmtree(self.folder, ignore_errors=True)
        (self.folder / "infra/production").mkdir(parents=True)
        shutil.copy(ROOT / "compose.dokploy.yaml", self.folder)
        shutil.copytree(ROOT / "infra/production/database", self.folder / "infra/production/database")

    def compose(self, *arguments):
        values = {**self.settings, **(self.archive_settings if self.archive_on else {})}
        environment = {"PATH": os.environ["PATH"], "HOME": os.environ.get("HOME", "/root"), **values}
        return run("docker", "compose", "-p", PROJECT, "-f", str(self.folder / "compose.dokploy.yaml"), *arguments, env=environment).stdout

    def up(self, archive_on):
        self.archive_on = archive_on
        self.compose("up", "-d", "--wait", *SERVICES)

    def inside(self, service, *command, check=True):
        return run("docker", "exec", f"{PROJECT}-{service}-1", *command, check=check)

    def archive(self, service, *arguments, check=True):
        result = self.inside(service, "archive", *arguments, check=check)
        return result.returncode, result.stdout + result.stderr

    def sql(self, service, statement, database=None):
        return self.inside(service, "psql", "-U", SERVICES[service], "-d", database or SERVICES[service], "-v", "ON_ERROR_STOP=1", "-qAtc", statement).stdout.strip()


def wait(ready, seconds, what):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if ready():
            return
        time.sleep(1)
    raise SystemExit(f"Waited {seconds} seconds for {what}")


def storage(settings):
    run("docker", "run", "-d", "--name", STORAGE, "--network", f"{PROJECT}_archive-egress", "--entrypoint", "sh", STORAGE_IMAGE, "-c",
        f"mkdir -p /data/archive && exec rclone serve s3 /data --addr :9000 --auth-key {settings['ARCHIVE_S3_KEY_ID']},{settings['ARCHIVE_S3_SECRET']}")


def watch(image):
    """Stands in for the outside watch: it only writes down which signals came."""
    run("docker", "run", "-d", "--name", WATCH, "--network", f"{PROJECT}_archive-egress", "--entrypoint", "python3", image, "-u", "-m", "http.server", "9001")


def signals(service):
    return run("docker", "logs", WATCH).stderr.count(f"GET /ping/rehearsal-{service} ")


def remove(server):
    run("docker", "rm", "-f", "-v", STORAGE, WATCH, check=False)
    server.compose("down", "-v", "--remove-orphans")


def rehearse(server):
    passed = lambda what, **facts: print(json.dumps({"passed": what, **facts}), flush=True)
    server.release()
    server.up(False)
    for service in SERVICES:
        server.sql(service, "CREATE TABLE people (n int PRIMARY KEY, at timestamptz DEFAULT clock_timestamp()); INSERT INTO people SELECT generate_series(1, 50)")
        assert server.sql(service, "SHOW archive_mode") == "off"
    passed("without its settings both databases run as before")

    storage(server.archive_settings)
    watch(server.image)
    started = time.monotonic()
    server.up(True)
    pause = round(time.monotonic() - started, 1)
    for service in SERVICES:
        assert server.sql(service, "SELECT count(*) FROM people") == "50"
        wait(lambda: "full copies: 0" not in server.archive(service, "status")[1], 60, f"the first full copy of {service}")
        wait(lambda: signals(service), 30, f"the first signal of {service}")
    passed("switched on over the same data, each database makes its first full copy and signals that all is well", seconds=pause)

    server.release()
    for service in SERVICES:
        server.sql(service, "INSERT INTO people SELECT generate_series(51, 100)")
    time.sleep(2)
    chosen = int(time.time())
    time.sleep(2)
    for service in SERVICES:
        server.sql(service, "DELETE FROM people WHERE n % 2 = 0; CREATE TABLE made_later (n int)")
    for service, name in SERVICES.items():
        server.archive(service, "back", time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(chosen)))
        beside = f"{name}_at_" + time.strftime("%Y%m%d%H%M%S", time.gmtime(chosen))
        assert server.sql(service, "SELECT count(*) FROM people", beside) == "100" and server.sql(service, "SELECT count(*) FROM people") == "50"
        old = server.archive(service, "use", beside)[1].split(" is kept as ")[1].split(":")[0]
        assert server.sql(service, "SELECT count(*), to_regclass('made_later') IS NULL FROM people") == "100|t"
        newer = server.archive(service, "use", old)[1].split(" is kept as ")[1].split(":")[0]
        assert server.sql(service, "SELECT count(*), to_regclass('made_later') IS NULL FROM people") == "50|f"
        server.archive(service, "use", newer)
        assert server.sql(service, "SELECT count(*) FROM people") == "100"
    passed("after a new release replaced its folder, both go back to a chosen second, and that can be undone")

    run("docker", "stop", STORAGE)
    for service in SERVICES:
        server.sql(service, "INSERT INTO people VALUES (101)")
        server.sql(service, "SELECT pg_switch_wal()")
    assert "DOES NOT ANSWER" in server.archive("identity-db", "status")[1]
    before = {service: signals(service) for service in SERVICES}
    time.sleep(10)
    assert before == {service: signals(service) for service in SERVICES}, "No signal while the storage is away"
    run("docker", "start", STORAGE)
    for service in SERVICES:
        wait(lambda: "waiting: 0" in server.archive(service, "status")[1], 180, "the storage to catch up")
        wait(lambda: signals(service) > before[service], 90, f"the signal of {service} to return")
    passed("the storage is away: saving goes on, the signal stops, and the storage catches up")

    clusters = {service: re.search(r"system identifier: *(\d+)", server.inside(service, "pg_controldata", "-D", "/var/lib/postgresql/data").stdout)[1] for service in SERVICES}
    server.compose("rm", "-s", "-f", "-v", *SERVICES)
    run("docker", "volume", "rm", f"{PROJECT}_iam_data", f"{PROJECT}_identity_data")
    server.up(True)
    for service, name in SERVICES.items():
        run("docker", "exec", "-e", f"ARCHIVE_CLUSTER={clusters[service]}", f"{PROJECT}-{service}-1", "archive", "back", "latest")
        server.archive(service, "use", f"{name}_at_latest")
        assert server.sql(service, "SELECT count(*), max(n) FROM people") == "101|101"
    passed("after the loss of both databases, new ones hold the last stored change")

    server.compose("stop", *SERVICES)
    for service in SERVICES:
        assert "received fast shutdown request" in run("docker", "logs", "--tail", "20", f"{PROJECT}-{service}-1").stderr
    server.up(False)
    for service in SERVICES:
        assert server.sql(service, "SHOW archive_mode") == "off" and server.sql(service, "SELECT count(*) FROM people") == "101"
    passed("it stops cleanly, and without its settings both run as before again")


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    with tempfile.TemporaryDirectory() as folder:
        server = Server(Path(folder) / "code", sys.argv[1])
        try:
            rehearse(server)
        finally:
            server.release()
            remove(server)


if __name__ == "__main__":
    main()
