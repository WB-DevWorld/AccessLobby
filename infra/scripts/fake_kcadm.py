#!/usr/bin/env python3
"""Stateful stand-in for the subset of Keycloak's kcadm.sh used by
infra/keycloak/reconcile-realm.sh. Test fixture only; never a real client.

State lives in $POLICY_FIXTURE/state.json and every call is appended to
calls.jsonl. Shapes follow Keycloak 26.8.2 as observed with the real CLI:
CSV rows without quotes, empty cells for null fields, executions listed depth
first, new executions DISABLED, and the execution update writing priority.
"""
import json
import os
import pathlib
import sys
import uuid

fixture = pathlib.Path(os.environ["POLICY_FIXTURE"])
state_path = fixture / "state.json"
state = json.loads(state_path.read_text())
args = sys.argv[1:]
command = args[0] if args else ""
path = args[1] if len(args) > 1 and not args[1].startswith("-") else ""


def option(name):
    return args[args.index(name) + 1] if name in args else None


def options(name):
    return [args[i + 1] for i, value in enumerate(args) if value == name and i + 1 < len(args)]


config = option("--config")
sets = options("-s")
with (fixture / "calls.jsonl").open("a") as stream:
    stream.write(json.dumps({"command": command, "path": path, "config": config, "args": args, "sets": sets,
                             "homePreserved": os.environ.get("HOME") == state.get("home")}) + "\n")


def save():
    state_path.write_text(json.dumps(state))


def fail(message="Resource not found", code=1):
    print(message, file=sys.stderr)
    sys.exit(code)


def setters():
    values = {}
    for item in options("-s"):
        key, _, value = item.partition("=")
        values[key] = value
    return values


def typed(value):
    """Like kcadm -s: JSON literals are typed, anything else is a string."""
    try:
        return json.loads(value)
    except ValueError:
        return value


def emit_json(value):
    print(json.dumps(value, indent=2, separators=(",", " : ")))


def emit_rows(rows):
    fields = (option("--fields") or "").split(",")
    for row in rows:
        cells = []
        for field in fields:
            value = row.get(field)
            cells.append("" if value is None else (str(value).lower() if isinstance(value, bool) else str(value)))
        print(",".join(cells))


def ignored(target):
    return any(target.startswith(prefix) for prefix in state.get("ignoreWrites", []))


if command in state.get("failCommands", []) or path in state.get("failPaths", []):
    fail("injected failure")

def seed_from_template(template_path, bind):
    """A realm imported from the template: its owned flows, config and bindings."""
    template = json.loads(pathlib.Path(template_path).read_text())
    seeded_configs = {str(uuid.uuid4()): dict(item) for item in template.get("authenticatorConfig", [])}
    by_alias = {item["alias"]: identifier for identifier, item in seeded_configs.items()}
    seeded = {}
    for flow in template.get("authenticationFlows", []):
        seeded[flow["alias"]] = {"id": str(uuid.uuid4()), "topLevel": flow["topLevel"], "executions": [
            {"id": str(uuid.uuid4()), "requirement": item["requirement"], "priority": item["priority"],
             **({"flow": item["flowAlias"]} if item.get("authenticatorFlow") else {"provider": item["authenticator"]}),
             **({"config": by_alias[item["authenticatorConfig"]]} if item.get("authenticatorConfig") else {})}
            for item in flow["authenticationExecutions"]]}
    return seeded, seeded_configs, template.get("browserFlow") if bind else "browser"


if state.get("seedFromTemplate"):
    seeded_flows, seeded_configs, binding = seed_from_template(state.pop("seedFromTemplate"), state.pop("bindTemplate", True))
    state.setdefault("flows", {}).update(seeded_flows)
    state.setdefault("configs", {}).update(seeded_configs)
    state["realm"]["browserFlow"] = binding
    save()

realm = state["realm"]
flows = state.setdefault("flows", {})
configs = state.setdefault("configs", {})
actions = state.setdefault("requiredActions", [])
DISPLAY = {"auth-cookie": "Cookie", "auth-username-password-form": "Username Password Form",
           "conditional-user-configured": "Condition - user configured",
           "conditional-credential": "Condition - credential", "auth-otp-form": "OTP Form",
           "webauthn-authenticator": "WebAuthn Authenticator",
           "auth-recovery-authn-code-form": "Recovery Authentication Code Form"}


def flow_rows(alias, level=0):
    rows = []
    for index, execution in enumerate(sorted(flows[alias]["executions"], key=lambda e: e["priority"])):
        sub = execution.get("flow")
        rows.append({"id": execution["id"], "requirement": execution["requirement"],
                     "providerId": None if sub else execution["provider"], "level": level, "index": index,
                     "priority": execution["priority"], "authenticationFlow": True if sub else None,
                     "displayName": sub or DISPLAY.get(execution["provider"], execution["provider"]),
                     "authenticationConfig": execution.get("config")})
        if sub:
            rows.extend(flow_rows(sub, level + 1))
    return rows


def find_execution(identifier):
    for flow in flows.values():
        for execution in flow["executions"]:
            if execution["id"] == identifier:
                return execution
    return None


def delete_flow(alias):
    for execution in flows[alias]["executions"]:
        configs.pop(execution.get("config") or "", None)
        if execution.get("flow"):
            delete_flow(execution["flow"])
    del flows[alias]


if command == "config":
    if config:
        pathlib.Path(config).write_text("private-fixture-state")
    sys.exit(0)

if command == "get":
    after = (fixture / "updated").exists()
    if path == "identity-provider/instances":
        # A one-row unfiltered read proves emptiness without enumerating providers.
        if any(value not in args for value in ["first=0", "max=1"]):
            sys.exit(3)
        response = state["providersAfter" if after else "providers"]
    elif path == "components":
        if "type=org.keycloak.storage.UserStorageProvider" not in args:
            sys.exit(3)
        response = state["storageAfter" if after else "storage"]
    elif path.startswith("realms/"):
        fields = option("--fields")
        # readbackOverride: an engine that kept or altered a written value.
        shown = {**realm, **(state.get("readbackOverride", {}) if after else {})}
        emit_json({key: shown.get(key) for key in fields.split(",")} if fields else shown)
        sys.exit(0)
    elif path == "authentication/required-actions":
        emit_rows(actions)
        sys.exit(0)
    elif path.startswith("authentication/required-actions/"):
        alias = path.rsplit("/", 1)[1]
        match = next((action for action in actions if action["alias"] == alias), None)
        if not match:
            fail()
        emit_json(match)
        sys.exit(0)
    elif path == "authentication/flows":
        emit_rows([{"id": flow["id"], "alias": alias} for alias, flow in flows.items() if flow["topLevel"]])
        sys.exit(0)
    elif path.startswith("authentication/flows/") and path.endswith("/executions"):
        alias = path.split("/")[2]
        if alias not in flows:
            fail()
        emit_rows(flow_rows(alias))
        sys.exit(0)
    elif path.startswith("authentication/config/"):
        identifier = path.rsplit("/", 1)[1]
        if identifier not in configs:
            fail()
        emit_json({"id": identifier, **configs[identifier]})
        sys.exit(0)
    else:
        sys.exit(3)
    if response == "ERROR":
        print("private-provider-details", file=sys.stderr)
        sys.exit(1)
    print(response)
    sys.exit(0)

if command == "update":
    if path.startswith("realms/"):
        (fixture / "updated").touch()
        if not ignored(path):
            realm.update({key: typed(value) for key, value in setters().items()})
    elif path.startswith("authentication/required-actions/"):
        alias = path.rsplit("/", 1)[1]
        match = next((action for action in actions if action["alias"] == alias), None)
        if not match:
            fail()
        if not ignored(path):
            match.update({key: typed(value) for key, value in setters().items()})
    elif path.startswith("authentication/flows/") and path.endswith("/executions"):
        body = json.loads(option("-b"))
        execution = find_execution(body["id"])
        if not execution or path.split("/")[2] not in flows:
            fail()
        if not ignored(path):
            execution["requirement"] = body["requirement"]
            execution["priority"] = body.get("priority", 0)
    else:
        sys.exit(3)
    save()
    sys.exit(0)

if command == "create":
    identifier = str(uuid.uuid4())
    if path == "authentication/flows":
        values = setters()
        if values["alias"] in flows:
            fail("Flow already exists", 1)
        flows[values["alias"]] = {"id": identifier, "topLevel": values.get("topLevel") == "true", "executions": []}
    elif path.startswith("authentication/flows/") and path.endswith("/executions/execution"):
        alias = path.split("/")[2]
        body = json.loads(option("-b"))
        if alias not in flows:
            fail()
        flows[alias]["executions"].append({"id": identifier, "requirement": "DISABLED",
                                           "provider": body["provider"], "priority": body["priority"]})
    elif path.startswith("authentication/flows/") and path.endswith("/executions/flow"):
        alias = path.split("/")[2]
        body = json.loads(option("-b"))
        if alias not in flows or body["alias"] in flows:
            fail("New flow alias name already exists", 1)
        flows[body["alias"]] = {"id": identifier, "topLevel": False, "executions": []}
        flows[alias]["executions"].append({"id": str(uuid.uuid4()), "requirement": "DISABLED",
                                           "flow": body["alias"], "priority": body["priority"]})
    elif path.startswith("authentication/executions/") and path.endswith("/config"):
        execution = find_execution(path.split("/")[2])
        if not execution:
            fail()
        body = json.loads(option("-b"))
        configs[identifier] = {"alias": body["alias"], "config": body["config"]}
        execution["config"] = identifier
    elif path == "authentication/register-required-action":
        values = setters()
        actions.append({"alias": values["providerId"], "enabled": True, "defaultAction": False})
    else:
        sys.exit(3)
    save()
    if "-i" in args:
        print(identifier)
    else:
        print(f"Created new resource with id '{identifier}'", file=sys.stderr)
    sys.exit(0)

if command == "delete":
    if path.startswith("authentication/flows/"):
        identifier = path.rsplit("/", 1)[1]
        alias = next((name for name, flow in flows.items() if flow["id"] == identifier), None)
        if not alias:
            fail()
        if realm.get("browserFlow") == alias:
            fail("Cannot delete flow, it's used", 1)
        delete_flow(alias)
        save()
        sys.exit(0)
    sys.exit(3)

sys.exit(3)
