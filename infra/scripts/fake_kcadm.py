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
import re
import sys
import uuid

fixture = pathlib.Path(os.environ["POLICY_FIXTURE"])
state_path = fixture / "state.json"
state = json.loads(state_path.read_text())
args = sys.argv[1:]
command = args[0] if args else ""
path = (args[1] if len(args) > 1 and not args[1].startswith("-") else "").replace("%20", " ")


def option(name):
    return args[args.index(name) + 1] if name in args else None


def options(name):
    return [args[i + 1] for i, value in enumerate(args) if value == name and i + 1 < len(args)]


config = option("--config")
sets = options("-s")
EMAIL_ACTION = "authentication/required-actions/UPDATE_EMAIL"
AMR_PREFIXES = ("authentication/config/", "authentication/executions/", "client-scopes", "default-default-client-scopes")
is_amr = path.startswith(AMR_PREFIXES) or (path.startswith("clients/") and "/default-client-scopes" in path)
label = command
if command == "update" and path == EMAIL_ACTION:
    label = "email-action"
elif command == "update" and path == "users/profile":
    label = "profile"
elif command == "update" and path.startswith("clients/") and not is_amr:
    label = "client-update"
elif command in ("create", "update") and is_amr and "/flows/" not in path:
    label = "sign-in-" + command
elif command == "create" and path == "localization/en":
    label = "names"


def log(entry):
    with (fixture / "calls.jsonl").open("a") as stream:
        stream.write(json.dumps({"config": config, "homePreserved": os.environ.get("HOME") == state.get("home"), **entry}) + "\n")


log({"command": label, "path": path, "args": args, "sets": sets})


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

if path == "users/profile":
    # The engine's own profile as kcadm prints it: an attribute's fields at four spaces.
    profile = state.get("profile") or {"attributes": [
        {"name": name, "displayName": "${%s}" % name, "validations": {"length": {"max": 255}},
         "required": {"roles": ["user"]}, "permissions": {"view": ["admin", "user"], "edit": ["admin", "user"]},
         "multivalued": False} for name in ("email", "firstName", "lastName")]}
    if command == "update":
        written = json.loads(pathlib.Path(option("-f")).read_text())
        if not ignored(path):
            state["profile"] = written
            save()
    else:
        text = re.sub(r"\[\s+(\"[^\[\]{}]*?\")\s+\]", lambda m: "[ " + re.sub(r"\s+", " ", m[1]) + " ]",
                      json.dumps(profile, indent=2, separators=(",", " : ")))
        text = re.sub(r"\[\n    \{", "[ {", text)
        text = text.replace("\n    },\n    {", "\n  }, {").replace("\n    }\n  ]", "\n  } ]")
        print(re.sub(r"(?m)^      ", "    ", text))
    sys.exit(0)


# Realm roles by name; only the sign-in check role (SIC-001) is read and made.
if path == "roles" or path.startswith("roles/"):
    roles = state.setdefault("realmRoles", [])
    if command == "get" and "/" in path:
        if path.split("/", 1)[1] not in roles:
            fail("Could not find role")
        emit_json({"name": path.split("/", 1)[1]})
    elif command == "create" and path == "roles":
        if not ignored(path):
            roles.append(setters()["name"])
            save()
    else:
        sys.exit(3)
    sys.exit(0)

# People by username, and their realm roles ("people": {username: {"id": ..., "roles": [...]}}).
people = state.setdefault("people", {})
if command == "get" and path == "users":
    wanted = next((item.split("=", 1)[1] for item in options("-q") if item.startswith("username=")), None)
    if "exact=true" not in options("-q") or wanted is None:
        sys.exit(3)
    if wanted in people:
        emit_rows([{"id": people[wanted]["id"]}])
    sys.exit(0)
if command == "get" and path.startswith("users/") and path.endswith("/role-mappings/realm"):
    match = next((person for person in people.values() if person["id"] == path.split("/")[1]), None)
    if not match:
        fail()
    emit_rows([{"name": name} for name in match["roles"]])
    sys.exit(0)
if command == "add-roles":
    match = next((person for person in people.values() if person["id"] == option("--uid")), None)
    if not match or option("--rolename") not in state.get("realmRoles", []):
        fail()
    if not ignored("add-roles"):
        match["roles"].append(option("--rolename"))
        save()
    sys.exit(0)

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

if state.pop("amrPreset", True) and not state.get("amrPresetDone"):
    # Realms already carry the sign-in method references (ADR 035) unless a test says otherwise.
    for flow in state.get("flows", {}).values():
        for execution in flow["executions"]:
            kind = {"auth-username-password-form": "pwd", "auth-otp-form": "otp", "webauthn-authenticator": "hwk",
                    "webauthn-authenticator-passwordless": "hwk",
                    "auth-recovery-authn-code-form": "otp"}.get(execution.get("provider"))
            if kind and not execution.get("config"):
                identifier = str(uuid.uuid4())
                state.setdefault("configs", {})[identifier] = {"alias": f"accesslobby-amr-{kind}-{execution['id'][:8]}",
                    "config": {"default.reference.value": kind, "default.reference.maxAge": state.get("amrAge", "2592000")}}
                execution["config"] = identifier
    state["amrPresetDone"] = True
    save()
else:
    state["amrPresetDone"] = True
    save()

if not state.get("resetFlowSeeded"):
    # The engine's built-in password reset flow. Realms already carry the settings of
    # RST-001 unless a test says otherwise ("resetFlow": "engine" or "cooldown").
    kind = state.get("resetFlow", "reconciled")
    email = {"id": str(uuid.uuid4()), "requirement": "REQUIRED", "provider": "reset-credential-email", "priority": 20}
    settings = {"reconciled": {"force-login": "true"}, "cooldown": {"emailResendCooldownSeconds": "45"}}.get(kind)
    if settings:
        email["config"] = str(uuid.uuid4())
        state.setdefault("configs", {})[email["config"]] = {"alias": "reset-email", "config": settings}
    state.setdefault("flows", {})["Reset - Conditional OTP"] = {"id": str(uuid.uuid4()), "topLevel": False, "executions": [
        {"id": str(uuid.uuid4()), "requirement": "REQUIRED", "provider": "conditional-user-configured", "priority": 10},
        {"id": str(uuid.uuid4()), "requirement": "REQUIRED", "provider": "reset-otp", "priority": 20}]}
    state["flows"]["reset credentials"] = {"id": str(uuid.uuid4()), "topLevel": True, "executions": [
        {"id": str(uuid.uuid4()), "requirement": "REQUIRED", "provider": "reset-credentials-choose-user", "priority": 10}, email,
        {"id": str(uuid.uuid4()), "requirement": "REQUIRED", "provider": "reset-password", "priority": 30},
        {"id": str(uuid.uuid4()), "requirement": "DISABLED" if kind == "reconciled" else "CONDITIONAL",
         "flow": "Reset - Conditional OTP", "priority": 40}]}
    state["realm"].setdefault("resetCredentialsFlow", "reset credentials")
    state["resetFlowSeeded"] = True
    save()

if not state.get("signInChecksSeeded"):
    # Realms already carry the sign-in check role and both checks, switched off (SIC-001),
    # unless a test says otherwise ("signInChecks": "absent").
    if state.get("signInChecks") != "absent":
        state.setdefault("realmRoles", []).append("accesslobby-sign-in-check")
        state.setdefault("requiredActions", []).extend([
            {"alias": "accesslobby-new-device-code", "enabled": False, "defaultAction": False, "priority": 1},
            {"alias": "accesslobby-second-step-required", "enabled": False, "defaultAction": False, "priority": 2}])
    state["signInChecksSeeded"] = True
    save()

realm = state["realm"]
if "smtpServer" in state:
    realm["smtpServer"] = state["smtpServer"]
flows = state.setdefault("flows", {})
configs = state.setdefault("configs", {})
actions = state.setdefault("requiredActions", [])
DISPLAY = {"auth-cookie": "Cookie", "auth-username-password-form": "Username Password Form",
           "conditional-user-configured": "Condition - user configured",
           "conditional-credential": "Condition - credential", "auth-otp-form": "OTP Form",
           "webauthn-authenticator": "WebAuthn Authenticator",
           "webauthn-authenticator-passwordless": "WebAuthn Passwordless Authenticator",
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

if command == "create" and path.startswith("realms/") and path.endswith("/partial-export"):
    # A read: every sign-in step setting, printed as kcadm prints the export
    # (Jackson: "[ {" opens a list, "}, {" splits entries, two spaces a level).
    if state.get("exportExit"):
        sys.exit(state["exportExit"])
    entries = []
    for identifier, value in configs.items():
        body = {"id": identifier, **value}
        if state.get("exportMasked") == "all" or identifier in state.get("exportMasked", []):
            body = {**body, "config": {key: "**********" for key in value.get("config", {})}}
        text = json.dumps(body, indent=2, separators=(",", " : "))
        entries.append("\n".join("  " + line for line in text.splitlines()[1:-1]))
    print('{\n  "realm" : "accesslobby-first-party",')
    if entries:
        print('  "authenticatorConfig" : [ {\n' + "\n  }, {\n".join(entries) + "\n  } ],")
    else:
        print('  "authenticatorConfig" : [ ],')
    print('  "enabled" : true\n}')
    sys.exit(0)

# --- Behaviours the rest of the reconciler needs (main's realm safety tests). ---
if path == EMAIL_ACTION:
    if command == "update":
        # "emailActionAfter": what the engine holds once the update succeeded.
        if not state.get("emailActionExit") and "emailActionAfter" in state:
            state["emailAction"] = state.pop("emailActionAfter")
            save()
        sys.exit(state.get("emailActionExit", 0))
    emit_json(state.get("emailAction", {"alias": "UPDATE_EMAIL", "enabled": True, "defaultAction": False,
                                        "config": {"verifyEmail": "true"}}))
    sys.exit(0)

if path == "authentication/flows/registration/executions":
    # The registration flow: "executions" in the state, or none at all.
    done = fixture / "executions-updated"
    if command == "update":
        done.write_text(option("-b"))
        log({"command": "flow-body", "path": path, "body": json.loads(done.read_text())})
        sys.exit(state.get("executionsUpdateExit", 0))
    rows = json.loads(json.dumps(state.get("executions", [])))
    if done.exists() and not state.get("executionsIgnoreUpdate"):
        change = json.loads(done.read_text())
        for row in rows:
            if row.get("id") == change["id"]:
                row.update(change)
    emit_json(rows)
    sys.exit(0)

if path == "clients" and command == "get":
    if state.get("clientsExit"):
        sys.exit(1)
    if option("--format") == "csv":
        wanted = (option("-q") or "").removeprefix("clientId=")
        emit_rows([row for row in state.get("clients", []) if row.get("clientId") == wanted])
        sys.exit(0)
    written = lambda row: fixture / ("clients-" + str(row.get("id")))
    rows = [dict(row, **json.loads(written(row).read_text())) if written(row).exists() else row
            for row in state.get("clients", [])]
    # Like the engine, --fields leaves out everything else. The engine always has a list of addresses.
    wanted = (option("--fields") or "").split(",")
    if "redirectUris" in wanted:
        rows = [{key: dict({"redirectUris": []}, **row)[key] for key in wanted if key in dict({"redirectUris": []}, **row)} for row in rows]
    emit_json(rows)
    sys.exit(0)

# The website's own client: its sign-in flow binding and level map (MFA-001).
website = next((row for row in state.get("clients", []) if path == f"clients/{row.get('id')}"
                and row.get("clientId") == "accesslobby-web"), None)
if website is not None and command == "get":
    # Like the engine, --fields prints nested maps as empty.
    emit_json({"id": website["id"], "attributes": {}, "authenticationFlowBindingOverrides": {}} if option("--fields") else website)
    sys.exit(0)
if website is not None and command == "update":
    if not state.get("bindingIgnored"):
        for key, value in setters().items():
            if key == "authenticationFlowBindingOverrides.browser":
                website["authenticationFlowBindingOverrides"] = {"browser": value} if value else {}
            elif key == 'attributes."acr.loa.map"':
                website.setdefault("attributes", {})["acr.loa.map"] = json.loads(value)
            else:
                sys.exit(3)
        save()
    sys.exit(0)

if command == "update" and path.startswith("clients/") and not is_amr:
    if not state.get("clientUpdateIgnored"):
        target = fixture / path.replace("/", "-")
        target.write_text(json.dumps({**(json.loads(target.read_text()) if target.exists() else {}), **{key: typed(value) for key, value in setters().items()}}))
    sys.exit(state.get("clientUpdateExit", 0))

if command == "create" and path == "localization/en":
    log({"command": "names-body", "path": path, "body": json.loads(option("-b"))})
    sys.exit(state.get("namesExit", 0))

if is_amr and not path.startswith("authentication/config/") and not path.startswith("authentication/executions/"):
    # The amr scope (ADR 035). By default the realm already has it.
    done = fixture / "amr-written.json"
    written = json.loads(done.read_text()) if done.exists() else []
    if command in ("create", "update"):
        body = option("-b")
        if not state.get("amrIgnoreWrites"):
            written.append(path)
            done.write_text(json.dumps(written))
        log({"command": "sign-in-body", "path": path, "body": json.loads(body) if body else None})
        sys.exit(state.get("amrWriteExit", 0))
    made = lambda prefix: any(item.startswith(prefix) for item in written)
    have = state.get("amr", {"scope": True, "mapper": True, "realmDefault": True, "apps": True})
    if path == "client-scopes":
        rows = [{"id": "scope-x", "name": "profile"}]
        if have.get("scope") or made("client-scopes"):
            rows.append({"id": "scope-amr", "name": "accesslobby-sign-in-methods"})
        emit_json(rows); sys.exit(0)
    if path.endswith("/protocol-mappers/models"):
        emit_json([{"name": "amr", "protocolMapper": "oidc-amr-mapper", "config": {"id.token.claim": "true"}}]
                  if have.get("mapper") or made("client-scopes/scope-amr/protocol-mappers") else [])
        sys.exit(0)
    if path == "default-default-client-scopes":
        emit_json([{"id": "scope-amr"}] if have.get("realmDefault") or made("default-default-client-scopes/") else [])
        sys.exit(0)
    if path.endswith("/default-client-scopes"):
        emit_json([{"id": "scope-amr"}] if have.get("apps") or made(path + "/") else [])
        sys.exit(0)
    sys.exit(3)

# Approved companies (SSO-001). "companyMetadata": issuer address -> published settings.
if path.startswith("identity-provider/") and not (command == "get" and path == "identity-provider/instances"
                                                  and option("--format") != "csv"):
    after = (fixture / "updated").exists()
    known = json.loads(state["providersAfter" if after else "providers"])

    def keep():
        state["providers"] = state["providersAfter"] = json.dumps(known)
        save()

    if command == "get" and path == "identity-provider/instances":
        emit_rows(known)
        sys.exit(0)
    if command == "create" and path == "identity-provider/import-config":
        address = json.loads(option("-b"))["fromUrl"].removesuffix("/.well-known/openid-configuration")
        if address not in state.get("companyMetadata", {}):
            fail("Internal error")
        emit_json(state["companyMetadata"][address])
        sys.exit(0)
    alias = path.split("/")[2] if path.count("/") > 1 else None
    match = next((item for item in known if item["alias"] == alias), None)
    if command == "create" and path == "identity-provider/instances":
        body = json.loads(pathlib.Path(option("-f")).read_text())
        log({"command": "company-body", "path": path, "body": body})
        known.append(body)
        keep()
        sys.exit(0)
    if not match:
        fail()
    if command == "get" and path.endswith("/mappers"):
        emit_json(state.get("companyMappers", []))
    elif command == "get":
        emit_json(match)
    elif command == "update" and option("-f"):
        body = json.loads(pathlib.Path(option("-f")).read_text())
        log({"command": "company-body", "path": path, "body": body})
        known[known.index(match)] = body
        keep()
    elif command == "update":
        if not ignored(path):
            match.update({key: typed(value) for key, value in setters().items()})
            keep()
    else:
        sys.exit(3)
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
        if state.get("browserSteps") is not None and alias == realm.get("browserFlow"):
            emit_json(state["browserSteps"])
            sys.exit(0)
        if alias not in flows:
            fail()
        rows = flow_rows(alias)
        if option("--format") == "csv":
            emit_rows(rows)
        else:
            emit_json(rows)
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
            values = {key: typed(value) for key, value in setters().items()}
            # kcadm treats a quoted segment as one key; realm attributes are strings.
            for key in [name for name in values if name.startswith('attributes."')]:
                realm.setdefault("attributes", {})[key[len('attributes."'):-1]] = str(values.pop(key))
            realm.update(values)
    elif path.startswith("authentication/required-actions/"):
        alias = path.rsplit("/", 1)[1]
        match = next((action for action in actions if action["alias"] == alias), None)
        if not match:
            fail()
        if not ignored(path):
            match.update({key: typed(value) for key, value in setters().items()})
    elif path.startswith("authentication/config/"):
        identifier = path.rsplit("/", 1)[1]
        if identifier not in configs:
            fail()
        if option("-b") is None:  # kcadm -s: read, set one entry, write back.
            for key, value in setters().items():
                if not ignored(path):
                    configs[identifier]["config"][key.removeprefix('config."').removesuffix('"')] = value
            save()
            sys.exit(0)
        body = json.loads(option("-b"))
        log({"command": "sign-in-body", "path": path, "body": body})
        if not state.get("amrIgnoreWrites"):
            configs[identifier] = {"alias": body["alias"], "config": body["config"]}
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
        if body["alias"] in {item.get("alias") for item in configs.values()}:
            fail("Authentication execution configuration " + body["alias"] + " already exists", 1)
        if is_amr:
            log({"command": "sign-in-body", "path": path, "body": body})
        if not (is_amr and state.get("amrIgnoreWrites")):
            configs[identifier] = {"alias": body["alias"], "config": body["config"]}
            execution["config"] = identifier
    elif path == "authentication/register-required-action":
        values = setters()
        actions.append({"alias": values["providerId"], "enabled": True, "defaultAction": False, "priority": 100})
    else:
        sys.exit(3)
    save()
    if "-i" in args:
        print(identifier)
    else:
        print(f"Created new resource with id '{identifier}'", file=sys.stderr)
    sys.exit(0)

if command == "delete":
    if path.startswith("authentication/executions/"):
        for flow in flows.values():
            flow["executions"] = [row for row in flow["executions"] if row["id"] != path.rsplit("/", 1)[1]]
        save()
        sys.exit(0)
    if path.startswith("authentication/flows/"):
        identifier = path.rsplit("/", 1)[1]
        alias = next((name for name, flow in flows.items() if flow["id"] == identifier), None)
        if not alias:
            fail()
        if realm.get("browserFlow") == alias or any(
                row.get("authenticationFlowBindingOverrides", {}).get("browser") == identifier for row in state.get("clients", [])):
            fail("Cannot delete flow, it's used", 1)
        delete_flow(alias)
        save()
        sys.exit(0)
    sys.exit(3)

sys.exit(3)
