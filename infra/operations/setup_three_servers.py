#!/usr/bin/env python3
"""Make the seven Dokploy services of three-server production (HOST-002, HOST-003).

    setup_three_servers.py settings.json                what is there and what is missing
    setup_three_servers.py settings.json --apply        make what is missing, deploy nothing
    setup_three_servers.py settings.json --release      point what exists at this release, deploy nothing
    setup_three_servers.py settings.json --deploy NAME  deploy one service, such as voter-1
    setup_three_servers.py settings.json --deploy all   the whole first install, in order
    setup_three_servers.py settings.json --monitoring   make and start what sends each server's health to the monitoring stack
    setup_three_servers.py settings.json --archive FILE give both databases their storage for going back to a chosen minute, deploy nothing

Run it on the owner's own computer. It asks for a Dokploy API key without
showing it, unless DOKPLOY_API_KEY is set.
settings.json holds addresses, so it stays outside Git (example in
docs/runbooks/three-server-production.md). --certificates names the folder
made by make-private-certificates.sh; its keys go only to Dokploy.

--apply changes nothing that exists, and --release only the source, the
images and GIT_SHA. Secrets are made once, live only in
Dokploy, and are read back from there. Nothing here prints a secret.
--monitoring also asks for the monitoring stack's own password (or reads
MONITORING_PASSWORD), and keeps it only in the three services it makes.
--archive reads the storage's own key from FILE (five lines: bucket, region,
endpoint, keyID, applicationKey). It makes the encryption key once and writes it
beside FILE, for the owner's password manager: without it nothing can be read back.
"""
import argparse
import base64
import getpass
import json
import os
from pathlib import Path
import re
import secrets
import time
from urllib import error, parse, request

REPOSITORY = "https://github.com/WB-DevWorld/AccessLobby.git"
MONITORING = "https://github.com/WB-DevWorld/Monitoring-Stack.git"
ADMIN = "accesslobby-admin"
IMAGES = {"application": ("IAM_IMAGE", "IAM_GATEWAY_IMAGE", "API_IMAGE", "WEB_IMAGE"), "database": ("DATABASE_IMAGE",), "voter": ()}
# In the order of the runbook's first install.
SERVICES = [("voter", 1), ("voter", 2), ("voter", 3), ("database", 3), ("database", 2), ("application", 1), ("application", 2)]
COMPOSE = {"voter": "voter", "database": "database", "application": "app"}
FILES = {"voter": ("ca.crt", "voter.crt", "voter.key"), "database": ("ca.crt", "server.crt", "server.key"),
         "application": ("ca.crt", "sign-in.crt", "sign-in.key")}
# Shared by every service that needs them, whichever server it is on.
SECRETS = {"IAM_DB_PASSWORD": ("application", "database"), "IDENTITY_DB_PASSWORD": ("application", "database"),
           "REPLICATION_PASSWORD": ("database",), "IAM_ADMIN_PASSWORD": ("application",), "API_DATABASE_PASSWORD": ("application",),
           "ACTIVATION_WORKER_SECRET": ("application",), "SESSION_SECRET": ("application",)}
PRIVATE = re.compile(r"10\.\d{1,3}\.\d{1,3}\.\d{1,3}")


class Problem(Exception):
    pass


def need(condition, message):
    if not condition:
        raise Problem(message)


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


class Dokploy:
    def __init__(self, origin, key):
        need(re.fullmatch(r"https://[a-z0-9.-]+", origin), "dokploy must be an https origin")
        self.origin, self.key = origin, key

    def __call__(self, method, body=None, **query):
        address = f"{self.origin}/api/{method}" + (f"?{parse.urlencode(query)}" if query else "")
        call = request.Request(address, data=None if body is None else json.dumps(body).encode(),
                               headers={"x-api-key": self.key, "Content-Type": "application/json"})
        try:
            with request.build_opener(NoRedirect).open(call, timeout=60) as response:
                raw = response.read()
        except error.HTTPError as problem:
            # Never the body: it can repeat what was sent.
            raise Problem(f"Dokploy answered {problem.code} to {method}") from None
        except OSError:
            raise Problem(f"Dokploy did not answer {method}") from None
        return json.loads(raw) if raw.strip() else None


def read_settings(path):
    settings = json.loads(Path(path).read_text(encoding="utf-8"))
    need(re.fullmatch(r"[0-9a-f]{40}", settings["source"]), "source must be a full commit")
    need(re.fullmatch(r"[A-Za-z0-9._/-]+", settings["ref"]), "ref must be a branch or tag")
    need(set(settings["servers"]) == {"1", "2", "3"}, "servers must be 1, 2 and 3")
    addresses = [server["private"] for server in settings["servers"].values()]
    need(len(set(addresses)) == 3 and all(PRIVATE.fullmatch(address) for address in addresses), "three different private addresses are needed")
    for name in (name for names in IMAGES.values() for name in names):
        need(re.fullmatch(r"ghcr\.io/wb-devworld/[a-z-]+@sha256:[0-9a-f]{64}", settings["images"].get(name, "")), f"{name} must be a published digest")
    need(all(re.fullmatch(r"[a-z0-9.-]+", settings["hosts"][name]) for name in ("web", "accounts", "api")), "hosts must be host names")
    return settings


def parse_env(text):
    return dict(line.split("=", 1) for line in (text or "").splitlines() if "=" in line and not line.startswith("#"))


def new_secret(name):
    if name == "SESSION_SECRET":
        return base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()
    return secrets.token_hex(32)


def shared_secrets(found):
    """Each secret once: from Dokploy when any service has it, and never two different ones."""
    result = {}
    for name in SECRETS:
        values = {env[name] for env in found.values() if env.get(name)}
        need(len(values) < 2, f"{name} differs between services: repair that by hand first")
        result[name] = values.pop() if values else new_secret(name)
    return result


def environment(kind, number, settings, secret):
    hosts, servers = settings["hosts"], settings["servers"]
    values = {"NODE_PRIVATE_IP": servers[str(number)]["private"],
              **{f"SERVER_{n}_PRIVATE_IP": servers[n]["private"] for n in "123"}}
    if kind != "application":
        values["NODE_NAME"] = f"server-{number}"
    else:
        values |= {"GIT_SHA": settings["source"], "WEB_BASE_URL": f"https://{hosts['web']}", "IAM_PUBLIC_ORIGIN": f"https://{hosts['accounts']}",
                   "IAM_PUBLIC_HOST": hosts["accounts"], "API_PUBLIC_ORIGIN": f"https://{hosts['api']}",
                   "OIDC_ISSUER": f"https://{hosts['accounts']}/realms/accesslobby-first-party", "ALLOWED_CLIENT_IDS": "accesslobby-web",
                   "IAM_ADMIN_USERNAME": ADMIN,
                   # Nobody signs up on a test install, and no email leaves it.
                   **dict.fromkeys(("PUBLIC_REGISTRATION_ENABLED", "IAM_VERIFY_EMAIL", "IAM_RESET_PASSWORD_ENABLED",
                                    "IAM_TERMS_ACCEPTANCE_REQUIRED"), "false"), "OPERATOR_MFA_REQUIRED": "true"}
    values |= {name: settings["images"][name] for name in IMAGES[kind]}
    values |= {name: secret[name] for name, kinds in SECRETS.items() if kind in kinds}
    return values


def realm(settings):
    template = (Path(__file__).resolve().parents[1] / "keycloak/realm.template.json").read_text(encoding="utf-8")
    hosts = settings["hosts"]
    return json.dumps(json.loads(template.replace("__WEB_ORIGIN__", f"https://{hosts['web']}").replace("__API_ORIGIN__", f"https://{hosts['api']}")), indent=2)


def mounts(kind, settings, certificates):
    files = {f"private-tls/{name}": (Path(certificates) / kind / name).read_text(encoding="ascii") for name in FILES[kind]}
    if kind == "application":
        files["keycloak-import/accesslobby-first-party-realm.json"] = realm(settings)
    return files


def find_environment(call, settings):
    projects = [project for project in call("project.all") or [] if project["name"] == settings["project"]]
    need(len(projects) < 2, "two Dokploy projects have this name")
    if not projects:
        return None
    environments = projects[0]["environments"]
    chosen = [item for item in environments if item["name"] == "production"] or environments
    return call("environment.one", environmentId=chosen[0]["environmentId"])


def existing(call, settings):
    place = find_environment(call, settings)
    found = {}
    for item in (place or {}).get("compose", []):
        need(item["name"] not in found, f"two services are named {item['name']}")
        found[item["name"]] = call("compose.one", composeId=item["composeId"])
    return place, found


def server_ids(call, settings):
    known = {}
    for server in call("server.all") or []:
        known.setdefault(server["name"], []).append(server["serverId"])
    result = {}
    for number, server in settings["servers"].items():
        need(len(known.get(server["dokploy"], [])) == 1, f"Dokploy has no single server named {server['dokploy']}")
        result[number] = known[server["dokploy"]][0]
    return result


def differences(kind, number, row, settings, servers):
    """What a service that exists has different from the plan. Names only, never values."""
    env = parse_env(row.get("env"))
    wanted = environment(kind, number, settings, {name: env.get(name) for name in SECRETS})
    result = [name for name, value in wanted.items() if env.get(name) != value or not value]
    result += [name for name, value in source_fields(kind, settings).items() if row.get(name) != value]
    if row.get("serverId") != servers[str(number)]:
        result.append("server")
    present = {mount.get("filePath") for mount in row.get("mounts") or []}
    wanted_files = {f"private-tls/{name}" for name in FILES[kind]}
    if kind == "application":
        wanted_files.add("keycloak-import/accesslobby-first-party-realm.json")
        present_hosts = {domain["host"] for domain in row.get("domains") or []}
        result += [f"domain for {name}" for name, host in settings["hosts"].items() if host not in present_hosts]
    return result + sorted(wanted_files - present)


def source_fields(kind, settings):
    return {"sourceType": "git", "customGitUrl": REPOSITORY, "customGitBranch": settings["ref"],
            "composePath": f"./compose.production-{COMPOSE[kind]}.yaml", "autoDeploy": False}


def apply(call, settings, certificates, say=print):
    servers = server_ids(call, settings)
    # Read every file before anything is made, so a missing one leaves nothing half done.
    files = {kind: mounts(kind, settings, certificates) for kind in FILES}
    place, found = existing(call, settings)
    if not place:
        call("project.create", {"name": settings["project"], "description": "AccessLobby on three servers"})
        place, found = existing(call, settings)
        need(place, "the new project cannot be read back")
        say(f"made project {settings['project']}")
    secret = shared_secrets({name: parse_env(row.get("env")) for name, row in found.items()})
    for kind, number in SERVICES:
        name = f"{kind}-{number}"
        if name in found:
            row = found[name]
        else:
            made = call("compose.create", {"name": name, "environmentId": place["environmentId"], "composeType": "docker-compose",
                                           "serverId": servers[str(number)]})
            row = call("compose.one", composeId=made["composeId"])
        identifier = row["composeId"]
        if not row.get("env"):
            env = environment(kind, number, settings, secret)
            call("compose.update", {"composeId": identifier, **source_fields(kind, settings),
                                    "env": "\n".join(f"{key}={value}" for key, value in env.items())})
        present = {mount.get("filePath") for mount in row.get("mounts") or []}
        for path, content in files[kind].items():
            if path not in present:
                call("mounts.create", {"type": "file", "serviceType": "compose", "serviceId": identifier, "mountPath": "/",
                                       "filePath": path, "content": content})
        if kind == "application":
            hosts = {domain["host"] for domain in row.get("domains") or []}
            for host, service, port in (("web", "web", 3000), ("api", "api", 3001), ("accounts", "iam-gateway", 8080)):
                if settings["hosts"][host] not in hosts:
                    call("domain.create", {"composeId": identifier, "domainType": "compose", "serviceName": service, "port": port, "path": "/",
                                           "host": settings["hosts"][host], "https": True, "certificateType": "none"})
        say(f"{name}: " + ("already there" if name in found else "made"))


def release(call, settings, say=print):
    """Point the services that exist at the release in the settings. Everything else in them stays."""
    _, found = existing(call, settings)
    for kind, number in SERVICES:
        name = f"{kind}-{number}"
        need(name in found and found[name].get("env"), f"{name} is not made yet: use --apply")
    for kind, number in SERVICES:
        name = f"{kind}-{number}"
        row, wanted = found[name], {image: settings["images"][image] for image in IMAGES[kind]}
        if kind == "application":
            wanted["GIT_SHA"] = settings["source"]
        env = "\n".join(f"{key}={wanted[key]}" if (key := line.split("=", 1)[0]) in wanted else line for line in row["env"].splitlines())
        changed = env != row["env"] or any(row.get(field) != value for field, value in source_fields(kind, settings).items())
        if changed:
            call("compose.update", {"composeId": row["composeId"], **source_fields(kind, settings), "env": env})
        say(f"{name}: " + ("set to this release" if changed else "already on this release"))


def monitoring(call, settings, password, say=print):
    """The monitoring stack's own collector on each server. It only sends, and publishes nothing."""
    wanted = settings.get("monitoring") or {}
    need(re.fullmatch(r"[0-9a-f]{40}|[A-Za-z0-9._/-]+", wanted.get("ref", "")), "monitoring.ref must be a branch, tag or commit")
    need(re.fullmatch(r"https://[a-z0-9.-]+/api/v1/write", wanted.get("write_url", "")), "monitoring.write_url must end in /api/v1/write")
    need(re.fullmatch(r"[A-Za-z0-9_-]{24,}", password), "that is not the monitoring password: it has 24 letters and digits or more")
    servers = server_ids(call, settings)
    place, found = existing(call, settings)
    need(place, "the project is not made yet: use --apply first")
    for number in "123":
        name = f"collector-{number}"
        if name not in found:
            made = call("compose.create", {"name": name, "environmentId": place["environmentId"], "composeType": "docker-compose",
                                           "serverId": servers[number]})
            found[name] = call("compose.one", composeId=made["composeId"])
        row = found[name]
        need(row.get("serverId") == servers[number], f"{name} is on another server")
        # No optional parts: AccessLobby has no metrics address of its own.
        env = {"AGENT_SERVER_NAME": f"accesslobby-production-{number}", "REMOTE_WRITE_URL": wanted["write_url"],
               "REMOTE_WRITE_USERNAME": "agent", "REMOTE_WRITE_PASSWORD": password, "COMPOSE_PROFILES": ""}
        call("compose.update", {"composeId": row["composeId"], "sourceType": "git", "customGitUrl": MONITORING, "customGitBranch": wanted["ref"],
                                "composePath": "./agent/compose.yaml", "autoDeploy": False, "env": "\n".join(f"{key}={value}" for key, value in env.items())})
        deploy(call, row["composeId"], name, say=say)


def storage_key(path):
    values = parse_env(Path(path).read_text(encoding="utf-8-sig"))
    patterns = {"bucket": r"[a-z0-9.-]{3,63}", "region": r"[a-z0-9-]+", "endpoint": r"https://[a-z0-9.-]+", "keyID": r"\S{8,}", "applicationKey": r"\S{16,}"}
    for name, pattern in patterns.items():
        need(re.fullmatch(pattern, values.get(name, "").strip()), f"{name} is missing or not right in the storage's file")
    return {name: values[name].strip() for name in patterns}


def archive(call, settings, path, say=print):
    """Both databases get the same six values. An encryption key that is in use is never replaced."""
    key = storage_key(path)
    _, found = existing(call, settings)
    names = ("database-3", "database-2")
    for name in names:
        need(name in found and found[name].get("env"), f"{name} is not made yet: use --apply")
    envs = {name: parse_env(found[name]["env"]) for name in names}
    beside = Path(path).with_name("AccessLobby encryption key.txt")
    known = {env["ARCHIVE_ENCRYPTION_KEY"] for env in envs.values() if env.get("ARCHIVE_ENCRYPTION_KEY")}
    if beside.exists():
        known.add(beside.read_text(encoding="utf-8").strip())
    need(len(known) < 2, "two different encryption keys: compare Dokploy and the file by hand first")
    encryption = known.pop() if known else secrets.token_hex(32)
    need(re.fullmatch(r"[0-9a-f]{64}", encryption), "the encryption key is not 64 hexadecimal characters")
    if not beside.exists():
        # On disk before Dokploy has it: history that is written can then always be read.
        beside.touch(mode=0o600)
        beside.write_text(encryption + "\n", encoding="utf-8")
    wanted = {"ARCHIVE_S3_PREFIX": f"{key['bucket']}/accesslobby", "ARCHIVE_S3_ENDPOINT": key["endpoint"], "ARCHIVE_S3_REGION": key["region"],
              "ARCHIVE_S3_KEY_ID": key["keyID"], "ARCHIVE_S3_SECRET": key["applicationKey"], "ARCHIVE_ENCRYPTION_KEY": encryption}
    for name in names:
        kept = [line for line in found[name]["env"].splitlines() if line.split("=", 1)[0] not in wanted]
        env = "\n".join([*kept, *(f"{field}={value}" for field, value in wanted.items())])
        changed = parse_env(env) != envs[name]
        if changed:
            call("compose.update", {"composeId": found[name]["composeId"], "env": env})
        say(f"{name}: " + ("has the storage now; deploy it to switch the archive on" if changed else "had the storage already"))
    say(f"Copy the encryption key into the password manager, then delete the file: {beside}")


def report(call, settings, say=print):
    servers = server_ids(call, settings)
    _, found = existing(call, settings)
    ready = True
    for kind, number in SERVICES:
        name = f"{kind}-{number}"
        problems = differences(kind, number, found[name], settings, servers) if name in found else ["not made yet"]
        ready &= not problems
        say(f"{name}: " + (", ".join(problems) if problems else f"as planned, {found[name].get('composeStatus')}"))
    shared_secrets({name: parse_env(row.get("env")) for name, row in found.items()})
    return ready


def deploy(call, identifier, name, wait=time.sleep, say=print):
    """Start one deployment and follow that very one to its end."""
    def rows():
        return {row["deploymentId"]: row["status"] for row in call("deployment.allByCompose", composeId=identifier)}
    before = set(rows())
    call("compose.deploy", {"composeId": identifier})
    say(f"{name}: deployment started")
    for _ in range(240):
        states = [status for key, status in rows().items() if key not in before]
        need(len(states) < 2, f"{name}: another deployment started at the same time")
        need(not {"error", "cancelled"} & set(states), f"{name}: the deployment failed; its log is in Dokploy")
        if states == ["done"]:
            return say(f"{name}: installed")
        wait(5)
    raise Problem(f"{name}: no result after 20 minutes; look in Dokploy")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("settings")
    parser.add_argument("--certificates")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--apply", action="store_true")
    action.add_argument("--release", action="store_true")
    action.add_argument("--monitoring", action="store_true")
    action.add_argument("--archive", metavar="FILE")
    action.add_argument("--deploy", metavar="NAME", choices=["all", *(f"{kind}-{number}" for kind, number in SERVICES)])
    options = parser.parse_args()
    try:
        settings = read_settings(options.settings)
        call = Dokploy(settings["dokploy"], os.environ.get("DOKPLOY_API_KEY") or getpass.getpass("Dokploy API key (stays hidden): ").strip())
        if options.apply:
            need(options.certificates, "--apply needs --certificates")
            apply(call, settings, options.certificates)
        if options.release:
            release(call, settings)
        if options.monitoring:
            monitoring(call, settings, os.environ.get("MONITORING_PASSWORD") or getpass.getpass("Monitoring password (stays hidden): ").strip())
            return 0
        if options.archive:
            archive(call, settings, options.archive)
            return 0
        if options.deploy:
            need(report(call, settings, say=lambda _: None), "not everything is as planned: run without --deploy to see what")
            found = existing(call, settings)[1]
            for name in [f"{kind}-{number}" for kind, number in SERVICES] if options.deploy == "all" else [options.deploy]:
                deploy(call, found[name]["composeId"], name)
            return 0
        return 0 if report(call, settings) else 1
    except Problem as problem:
        print(f"Stopped: {problem}")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
