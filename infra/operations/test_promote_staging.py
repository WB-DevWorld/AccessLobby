import copy
import inspect
import io
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import promote_staging as stage

OLD, NEW, TREE = "1" * 40, "2" * 40, "3" * 40


def image(role, value):
    return "ghcr.io/wb-devworld/accesslobby-" + role + "@sha256:" + value * 64


# Private Dokploy identifiers are never committed; tests use placeholders.
STAGING_APP = "accesslobby-staging-test"
QUALIFIED_COMPOSE = "qualified-compose-id"
QUALIFIED_ENVIRONMENT = "qualified-environment-id"


class StageTests(unittest.TestCase):
    def setUp(self):
        if stage.TARGET == "staging":
            stage.configure("staging", STAGING_APP)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.journal = Path(self.directory.name) / "promotion.json"
        self.images = {r: {"reference": image(r, "9")} for r in stage.KEYS}
        pins = {key: image(role, "1") for role, key in stage.KEYS.items()}
        pins["GIT_SHA"] = OLD
        settings = {"WEB_BASE_URL": stage.WEB, "OIDC_ISSUER": stage.ISSUER,
                    "IAM_PUBLIC_ORIGIN": stage.ISSUER.split("/realms/")[0],
                    "IAM_VERIFY_EMAIL": "false", "IAM_RESET_PASSWORD_ENABLED": "false",
                    "PUBLIC_REGISTRATION_ENABLED": "false", "OPERATOR_MFA_REQUIRED": "false",
                    "SESSION_SECRET": '"not shown"'}
        self.row = dict(composeId="abc", appName=stage.PROJECT, environmentId="stg",
                        composeType="docker-compose", sourceType="github", owner="WB-DevWorld",
                        repository="AccessLobby", composePath="./compose.dokploy.yaml", autoDeploy=False,
                        isolatedDeployment=False, createEnvFile=True, command="", composeStatus="done",
                        serverId=None, githubId="repo-reader", mounts=[], domains=[], serviceNetworks=[],
                        pullImages=False, randomize=False, enableSubmodules=False, isolatedDeploymentsVolume=False,
                        environment={"project": {}}, branch="main",
                        env="".join(f"{k}={v}\r\n" for k, v in {**settings, **pins}.items()))
        _, fingerprint = stage.target_snapshot(self.row, "stg", "abc")
        self.policy = dict(composeId="abc", environmentId="stg", configurationFingerprint=fingerprint,
                           preserve={k: pins[k] for k in ("IAM_IMAGE", "IAM_GATEWAY_IMAGE")},
                           bootstrap={"phase": "installed", "pins": pins, "branch": "main"},
                           qualifiedSource=NEW, docker="/usr/bin/docker")
        self.rows, self.queue, self.posts = [], [], []
        self.containers = [{"name": stage.PROJECT + "-api-1", "state": "running"}]
        self.runtime, self.refs, self.guard, self.smoke = Mock(), Mock(), Mock(), Mock()

    def call(self, name, params, *, write=False):
        if write:
            self.posts.append((name, params))
        if name == "compose.one":
            return copy.deepcopy(self.row)
        if name == "patch.byEntityId":
            return []
        if name == "docker.getContainersByAppNameMatch":
            self.assertEqual(params, {"appName": stage.PROJECT, "appType": "docker-compose"})
            return self.containers
        if name == "deployment.queueList":
            self.assertEqual(params, {})
            return self.queue
        if name == "deployment.allByCompose":
            return list(self.rows)
        if name == "compose.update":
            self.row.update(params)
            return self.row
        if name == "compose.deploy":
            self.assertNotIn("freshVolumes", params)
            self.rows.append({"deploymentId": "new", "composeId": "abc", "status": "done",
                              "description": "Commit: " + NEW})
            return {"success": True, "composeId": "abc"}
        self.fail(name)

    def promote(self, call=None):
        return stage.promote(self.policy, self.journal, call or self.call, NEW, TREE, self.images,
                             refs=self.refs, guard=self.guard, runtime=self.runtime, smoke=self.smoke,
                             databases=Mock(return_value={"identity-db": "old", "iam-db": "old"}), jobs=Mock())

    def test_apply_only_three_pins_and_immutable_tag_then_replay_without_writes(self):
        original = self.row["env"]
        self.assertEqual(self.promote(), "installed")
        self.assertEqual([n for n, _ in self.posts], ["compose.update", "compose.deploy"])
        self.assertEqual(self.row["branch"], stage.TAG_PREFIX + NEW)
        before, _ = stage.dotenv(original, {})
        after, _ = stage.dotenv(self.row["env"], {})
        self.assertEqual({k for k in before if before[k] != after[k]}, set(stage.REPLACED))
        self.assertEqual(original.count("\r\n"), self.row["env"].count("\r\n"))
        state = json.loads(self.journal.read_text())
        self.assertEqual(state["phase"], "installed")
        self.assertNotIn("not shown", self.journal.read_text())
        self.assertEqual(self.promote(), "already-installed")
        self.assertEqual(len(self.posts), 2)
        self.assertEqual(self.smoke.call_count, 2)

    def test_existing_custom_git_provider_uses_its_own_branch_field(self):
        self.row.update(sourceType="git", branch=None, customGitUrl="https://github.com/WB-DevWorld/AccessLobby.git",
                        customGitBranch="main")
        _, self.policy["configurationFingerprint"] = stage.target_snapshot(self.row, "stg", "abc")
        self.assertEqual(self.promote(), "installed")
        self.assertEqual(self.posts[0][1]["customGitBranch"], stage.TAG_PREFIX + NEW)
        self.assertNotIn("branch", self.posts[0][1])
        self.assertIsNone(self.row["branch"])

    def test_other_repo_or_embedded_git_credential_refused(self):
        for remote in ("https://github.com/other/AccessLobby.git", "https://example.invalid/WB-DevWorld/AccessLobby.git",
                       "https://user:dummy@github.com/WB-DevWorld/AccessLobby.git"):
            with self.subTest(remote=remote), self.assertRaisesRegex(stage.OpsError, "unexpected_staging_repository"):
                stage.branch_field(dict(sourceType="git", customGitUrl=remote))

    def test_ambiguous_queue_is_never_reposted(self):
        def lost(name, params, **kwargs):
            result = self.call(name, params, **kwargs)
            if name == "compose.deploy":
                raise stage.OpsError("response_lost")
            return result
        with self.assertRaisesRegex(stage.OpsError, "response_lost"):
            self.promote(lost)
        self.assertEqual(json.loads(self.journal.read_text())["phase"], "queue-intent")
        with self.assertRaisesRegex(stage.OpsError, "unfinished"):
            self.promote()
        self.assertEqual(len(self.posts), 2)

    def test_readback_failure_stops_next_promotion(self):
        self.smoke.side_effect = stage.OpsError("api_readback_failed")
        with self.assertRaisesRegex(stage.OpsError, "api_readback_failed"):
            self.promote()
        self.assertFalse((self.journal.parent / ("installed-" + NEW + ".json")).exists())
        with self.assertRaisesRegex(stage.OpsError, "unfinished"):
            self.promote()

    def test_settings_or_origin_drift_or_running_operation_refuse_before_writes(self):
        self.row["domains"] = [{"host": "unexpected"}]
        with self.assertRaisesRegex(stage.OpsError, "enrolled_configuration_changed"):
            self.promote()
        self.row["domains"] = []
        self.row["autoDeploy"] = True
        with self.assertRaisesRegex(stage.OpsError, "staging_target"):
            self.promote()
        self.row["autoDeploy"] = False
        self.row["environmentId"] = "production"
        with self.assertRaisesRegex(stage.OpsError, "staging_target"):
            self.promote()
        self.row["environmentId"] = "stg"
        self.rows = [{"deploymentId": "other", "composeId": "abc", "status": "running"}]
        with self.assertRaisesRegex(stage.OpsError, "competing_deployment"):
            self.promote()
        self.assertEqual(self.posts, [])

    def test_concurrent_config_edit_prevents_update(self):
        count = 0
        def race(name, params, **kwargs):
            nonlocal count
            if name == "compose.one":
                count += 1
                if count == 2:
                    self.row["env"] = self.row["env"].replace("not shown", "changed")
            return self.call(name, params, **kwargs)
        with self.assertRaisesRegex(stage.OpsError, "enrolled_configuration_changed"):
            self.promote(race)
        self.assertFalse(self.journal.exists())
        self.assertEqual(self.posts, [])

    def test_pending_jobs_without_a_deployment_row_refuse_before_writes(self):
        for state in ("waiting", "delayed", "active", "unknown"):
            self.queue = [{"data": {"composeId": "abc"}, "state": state}]
            with self.subTest(state=state), self.assertRaisesRegex(stage.OpsError, "competing_deployment"):
                self.promote()
        self.assertFalse(self.journal.exists())
        self.assertEqual(self.posts, [])
        self.queue = [{"data": {"composeId": "unrelated"}, "state": "waiting"},
                      {"data": {"composeId": "abc"}, "state": "completed"}]
        self.assertEqual(self.promote(), "installed")

    def test_leftovers_of_a_failed_install_refuse_before_writes(self):
        self.containers.append({"name": "32c3d8769936_" + stage.PROJECT + "-iam-1", "state": "created"})
        with self.assertRaisesRegex(stage.OpsError, "leftover_containers_from_failed_install"):
            self.promote()
        self.assertEqual(self.posts, [])

    def test_unrecognized_queue_response_refuses_before_writes(self):
        self.queue = {"jobs": []}
        with self.assertRaisesRegex(stage.OpsError, "invalid_deployment_queue"):
            self.promote()
        self.assertEqual(self.posts, [])

    def test_new_deployment_history_after_config_refuses_enqueue(self):
        def race(name, params, **kwargs):
            result = self.call(name, params, **kwargs)
            if name == "compose.update":
                self.rows.append({"deploymentId": "other", "composeId": "abc", "status": "done"})
            return result
        with self.assertRaisesRegex(stage.OpsError, "competing_deployment"):
            self.promote(race)
        state = json.loads(self.journal.read_text())
        self.assertEqual(state["phase"], "config-intent")
        self.assertEqual(state["priorDeploymentCount"], 0)
        self.assertRegex(state["priorDeploymentIdsSha256"], r"^[a-f0-9]{64}$")
        with self.assertRaisesRegex(stage.OpsError, "unfinished"):
            self.promote()
        self.assertEqual([name for name, _ in self.posts], ["compose.update"])

    def test_same_revision_rebuilt_different_digest_is_not_a_noop(self):
        self.promote()
        self.images["web"]["reference"] = image("web", "8")
        with self.assertRaisesRegex(stage.OpsError, "same_source_different_publication"):
            self.promote()
        self.assertEqual(len(self.posts), 2)

    def test_multiline_and_duplicate_variables_refused(self):
        for extra in ('K="unclosed\nNEXT=value\n', "GIT_SHA=" + NEW + "\n", "OTHER=abc\\\n"):
            with self.subTest(extra=extra), self.assertRaises(stage.OpsError):
                stage.dotenv(self.row["env"] + extra, {})

    def test_candidate_containerd_index_requires_matching_child(self):
        pins = self.policy["bootstrap"]["pins"]
        model = {"platformDigest": "sha256:" + "2"*64, "configDigest": "sha256:" + "3"*64,
                 "indexDigest": "sha256:" + "4"*64}
        candidates = {r: model for r in ("api", "web")}
        def found(tool, project, service, role):
            return {"imageRef": pins[stage.KEYS[role]], "state": "running", "health": None,
                    "os": "linux", "architecture": "amd64", "observedSource": OLD,
                    "manifestDigest": model["platformDigest"], "manifestOs": "linux",
                    "manifestArchitecture": "amd64", "imageId": model["indexDigest"]}
        with patch.object(stage, "observe", side_effect=found):
            stage.check_runtime("read-only", pins, candidates)
        def wrong(*args):
            return {**found(*args), "manifestDigest": None, "manifestOs": None, "manifestArchitecture": None}
        with patch.object(stage, "observe", side_effect=wrong):
            with self.assertRaisesRegex(stage.OpsError, "published_image_identity_mismatch"):
                stage.check_runtime("read-only", pins, candidates)

    def test_database_tag_drift_and_failed_migration_rejected(self):
        db = dict(state="running", health="healthy", imageRef=stage.POSTGRES_IMAGE, imageId="id1")
        with patch.object(stage, "observe", return_value=db), patch.object(stage, "docker_read", return_value=b"id2"):
            with self.assertRaisesRegex(stage.OpsError, "database_tag_mapping_changed"):
                stage.database_state("docker")
        pins = self.policy["bootstrap"]["pins"]
        job = dict(id="123", state="exited", imageRef=pins["API_IMAGE"])
        with patch.object(stage, "observe", return_value=job), patch.object(stage, "docker_read", return_value=b"1"):
            with self.assertRaisesRegex(stage.OpsError, "compose_prerequisite_failed"):
                stage.completed_jobs("docker", pins)

    def test_database_engine_may_only_stay_or_move_to_the_reviewed_pin(self):
        old, new = ("postgres:17.11", "id1"), (stage.POSTGRES_IMAGE, "id2")
        for before, after, kept in [(old, old, True), (new, new, True), (old, new, True), (new, old, False),
                                    (old, ("postgres:17.11", "id3"), False), (new, (stage.POSTGRES_IMAGE, "id3"), False)]:
            with self.subTest(before=before, after=after):
                self.assertEqual(stage.database_engines_kept({"iam-db": before}, {"iam-db": after}), kept)

    def test_two_new_jobs_are_ambiguous_even_if_one_has_right_commit(self):
        self.rows = [dict(composeId="abc", deploymentId=val, status="done", description="Commit: " + NEW)
                     for val in ("one", "two")]
        with self.assertRaisesRegex(stage.OpsError, "competing_deployment"):
            stage.wait_for_job(self.call, "abc", set(), NEW)

    def test_git_ref_must_match_main_tag_and_have_no_shadow_branch(self):
        def result(address, headers, **kwargs):
            if "heads/main" in address:
                return {"ref": "refs/heads/main", "object": {"sha": NEW, "type": "commit"}}
            return {"ref": "refs/tags/" + stage.TAG_PREFIX + NEW, "object": {"sha": NEW, "type": "commit"}}
        with patch.dict("os.environ", GITHUB_TOKEN="test"), patch.object(stage, "http_json", side_effect=result):
            with self.assertRaisesRegex(stage.OpsError, "branch_shadows"):
                stage.git_refs(NEW)

    def test_audit_summary_requires_role_bound_runtime_manifests(self):
        rows = [{"role": r, "reference": image(r, "3"), "manifest": {"platform": "linux/amd64",
                 "kind": "single-runtime-platform-index", "configDigest": "sha256:" + "5"*64,
                 "platformManifestDigest": "sha256:" + "6"*64}} for r in stage.ROLES]
        data = dict(contract="accesslobby.published-release-identity.v1", sourceSha=NEW, sourceTree=TREE,
                    auditPassed=True, promotionAuthorized=False, liveIamSelected=False, images=rows)
        self.assertTrue(stage.release_data(data, NEW, TREE)["web"]["platformDigest"].endswith("6"*64))
        rows[0]["reference"] = "latest"
        with self.assertRaises(stage.OpsError):
            stage.release_data(data, NEW, TREE)

    def test_wrong_checkout_or_out_of_scope_change_refused(self):
        for changed in (b"apps/api/migrations/new.sql\0", b"apps/web/app/api/auth/route.ts\0",
                        b"apps/web/public/sw.js\0", b"apps/web/app/admin/page.tsx\0", b".github/workflows/publish.yml\0",
                        b"CURRENT-WORK.md.old\0", b"CURRENT-WORK.md\0apps/api/migrations/new.sql\0"):
            with patch.object(stage, "run_tool", side_effect=[
                    NEW.encode(), TREE.encode(), b"", b"", changed]):
                with self.assertRaisesRegex(stage.OpsError, "changed_scope_needs_qualification"):
                    stage.guard_git(NEW, TREE, OLD, OLD)
        with patch.object(stage, "run_tool", side_effect=[
                NEW.encode(), TREE.encode(), b"", b"", b"apps/web/components/nav.css\0CURRENT-WORK.md\0"]):
            stage.guard_git(NEW, TREE, OLD, OLD)



class ProductionTargetTests(StageTests):
    """The production target reuses every staging check with production origins."""

    def setUp(self):
        stage.configure("production", "accesslobby-production-app")
        self.addCleanup(stage.configure, "staging", STAGING_APP)
        super().setUp()

    def test_production_origins_tag_prefix_and_project_are_selected(self):
        self.assertEqual(stage.WEB, "https://app.accesslobby.com")
        self.assertEqual(stage.API, "https://api.accesslobby.com")
        self.assertEqual(stage.ISSUER, "https://accounts.accesslobby.com/realms/accesslobby-first-party")
        self.assertEqual(stage.TAG_PREFIX, "accesslobby-production-")
        self.assertEqual(self.promote(), "installed")
        self.assertEqual(self.row["branch"], "accesslobby-production-" + NEW)
        self.assertEqual(self.posts[1][1]["title"], "AccessLobby production " + NEW)

    def test_staging_origins_or_missing_application_name_are_refused(self):
        row = copy.deepcopy(self.row)
        row["env"] = row["env"].replace("https://app.accesslobby.com", "https://staging.accesslobby.com")
        with self.assertRaisesRegex(stage.OpsError, "staging_origins_required"):
            stage.target_snapshot(row, "stg", "abc")
        for name in (None, "", "Bad Name", "x"):
            with self.assertRaisesRegex(stage.OpsError, "target_application_name_required"):
                stage.configure("production", name)

    def test_production_source_must_be_on_main_with_exact_tag(self):
        def result(compare):
            def answer(address, headers, **kwargs):
                if "/compare/" in address:
                    self.assertTrue(address.endswith("/compare/" + NEW + "...main"))
                    return compare
                if "heads/" in address:
                    return None
                return {"ref": "refs/tags/" + stage.TAG_PREFIX + NEW, "object": {"sha": NEW, "type": "commit"}}
            return answer
        with patch.dict("os.environ", GITHUB_TOKEN="test"):
            for good in ({"status": "ahead", "behind_by": 0}, {"status": "identical", "behind_by": 0}):
                with patch.object(stage, "http_json", side_effect=result(good)):
                    stage.git_refs(NEW)
            for bad in ({"status": "diverged", "behind_by": 1}, {"status": "behind", "behind_by": 2}, {}):
                with patch.object(stage, "http_json", side_effect=result(bad)):
                    with self.assertRaisesRegex(stage.OpsError, "source_not_on_main"):
                        stage.git_refs(NEW)

    def test_git_ref_must_match_main_tag_and_have_no_shadow_branch(self):
        def result(address, headers, **kwargs):
            if "/compare/" in address:
                return {"status": "ahead", "behind_by": 0}
            return {"ref": "refs/tags/" + stage.TAG_PREFIX + NEW, "object": {"sha": NEW, "type": "commit"}}
        with patch.dict("os.environ", GITHUB_TOKEN="test"), patch.object(stage, "http_json", side_effect=result):
            with self.assertRaisesRegex(stage.OpsError, "branch_shadows"):
                stage.git_refs(NEW)

    def test_production_receipt_refuses_staging_policy_and_never_contacts_control_plane(self):
        root = self.journal.parent
        policy = dict(self.policy, contract="accesslobby.staging-enrollment.v1", appName="accesslobby-production-app",
                      origin="https://control.example.test", recoveryEvidenceSha256="a" * 64,
                      compatibilityEvidenceSha256="b" * 64)
        stage.atomic_json(root / "policy.json", policy)
        receipt = root / "receipt.json"
        env = dict(ACCESSLOBBY_PRODUCTION_POLICY=str(root / "policy.json"), DOKPLOY_PRODUCTION_COMPOSE_ID="abc",
                   DOKPLOY_ORIGIN="https://control.example.test", PRODUCTION_APPROVED_TAG="x")
        argv = ["promote_staging.py", "--target", "production", "--identity", str(root / "missing.json"),
                "--source", NEW, "--tree", TREE, "--receipt", str(receipt)]
        with patch.dict("os.environ", env, clear=True), patch("sys.argv", argv), \
                patch.object(stage, "control") as control, patch("sys.stdout", new_callable=io.StringIO):
            self.assertEqual(stage.main(), 1)
        control.assert_not_called()
        data = json.loads(receipt.read_text())
        self.assertEqual((data["contract"], data["target"], data["reason"]),
                         ("accesslobby.production-installation.v1", "production", "staging_enrollment_required"))


class PrivateQualificationTests(StageTests):
    ORIGIN = "https://enrolled.example.test"

    def enrolled(self):
        row = copy.deepcopy(self.row)
        row["composeId"] = QUALIFIED_COMPOSE
        row["environmentId"] = QUALIFIED_ENVIRONMENT
        pins, fingerprint = stage.target_snapshot(row, QUALIFIED_ENVIRONMENT, QUALIFIED_COMPOSE)
        policy = {"contract": "accesslobby.staging-enrollment.v1", "composeId": QUALIFIED_COMPOSE, "appName": STAGING_APP,
                  "environmentId": QUALIFIED_ENVIRONMENT, "configurationFingerprint": fingerprint,
                  "origin": self.ORIGIN, "stateDirectory": str(self.journal.parent),
                  "preserve": {key: pins[key] for key in ("IAM_IMAGE", "IAM_GATEWAY_IMAGE")},
                  "bootstrap": {"phase": "installed", "branch": "main", "pins": pins}}
        images = {"api": {"reference": pins["API_IMAGE"]}, "web": {"reference": pins["WEB_IMAGE"]}}
        return row, policy, pins, images

    def qualify(self, row, policy, images, source=OLD):
        calls = []
        def call(method, params, *, write=False):
            calls.append((method, write, params))
            if write or method != "compose.one":
                raise AssertionError(method)
            return copy.deepcopy(row)
        with patch.dict("os.environ", DOKPLOY_STAGING_COMPOSE_ID=QUALIFIED_COMPOSE,
                        DOKPLOY_ORIGIN=self.ORIGIN):
            result = stage.private_qualification(policy, images, source, call)
        return result, calls

    def invoke(self, row, policy, *, origin=ORIGIN, audited=True):
        root = self.journal.parent
        stage.atomic_json(root / "policy.json", policy)
        args = SimpleNamespace(source=OLD, tree=TREE, identity=root / "identity.json", receipt=root / "receipt.json")
        images = [{"role": role, "reference": image(role, "1"), "manifest": {
            "platform": "linux/amd64", "kind": "single-manifest", "configDigest": "sha256:" + "1" * 64}}
            for role in stage.ROLES]
        args.identity.write_text(json.dumps(dict(contract="accesslobby.published-release-identity.v1",
            sourceSha=OLD, sourceTree=TREE, auditPassed=audited, promotionAuthorized=False,
            liveIamSelected=False, images=images)))
        env = dict(DOKPLOY_API_KEY="dummy-key", DOKPLOY_ORIGIN=origin, ACCESSLOBBY_STAGING_POLICY=str(root / "policy.json"),
                   DOKPLOY_STAGING_COMPOSE_ID=QUALIFIED_COMPOSE)
        with patch.dict("os.environ", env, clear=True), patch.object(stage, "control", return_value=row) as control, \
                patch("sys.stdout", new_callable=io.StringIO) as out:
            status = stage.qualify_private(args)
        receipt = json.loads(args.receipt.read_text())
        args.receipt.unlink()
        self.assertEqual(receipt, json.loads(out.getvalue()))
        self.assertEqual(status, int(receipt["status"] == "failed"))
        self.assertIs(receipt["deploymentAuthorized"], False)
        self.assertIs(receipt["productionAuthorized"], False)
        for private in ("dummy-key", self.ORIGIN, QUALIFIED_COMPOSE, QUALIFIED_ENVIRONMENT,
                        "not shown", "OPERATOR_MFA_REQUIRED", "ghcr.io", policy["configurationFingerprint"]):
            self.assertNotIn(private, out.getvalue())
        return receipt, control

    def test_control_requires_exact_protected_origin_even_for_valid_https(self):
        row, policy, _, _ = self.enrolled()
        for configured, supplied in ((self.ORIGIN, "https://other.example.test"), (self.ORIGIN, self.ORIGIN + ":8443"),
                                     (None, self.ORIGIN), ("http://example.test", "http://example.test")):
            with self.subTest(configured=configured, supplied=supplied):
                changed = dict(policy, origin=configured)
                if configured is None:
                    del changed["origin"]
                receipt, control = self.invoke(row, changed, origin=supplied)
                control.assert_not_called()
                self.assertEqual(receipt["reason"], "invalid_control_plane_origin")
        receipt, control = self.invoke(row, policy)
        control.assert_called_once_with(self.ORIGIN, "dummy-key", "compose.one", {"composeId": QUALIFIED_COMPOSE})
        self.assertEqual(receipt["status"], "passed")

    def test_private_application_name_and_compose_id_come_from_protected_inputs(self):
        row, policy, _, _ = self.enrolled()
        for name in (None, "", "Bad Name"):
            changed = dict(policy, appName=name)
            if name is None:
                del changed["appName"]
            with self.subTest(name=name):
                receipt, control = self.invoke(row, changed)
                control.assert_not_called()
                self.assertEqual(receipt["reason"], "target_application_name_required")
        receipt, control = self.invoke(row, dict(policy, environmentId="x"))
        control.assert_not_called()
        self.assertEqual(receipt["reason"], "staging_enrollment_required")
        source = Path(stage.__file__).read_text()
        for committed in ("realjanelove", "accesslobby-accesslobby", "QUALIFICATION_COMPOSE"):
            self.assertNotIn(committed, source)

    def test_unverified_publication_and_missing_state_prevent_transport(self):
        row, policy, _, _ = self.enrolled()
        receipt, control = self.invoke(row, policy, audited=False)
        control.assert_not_called()
        self.assertEqual(receipt["reason"], "audited_publication_required")
        receipt, control = self.invoke(row, dict(policy, stateDirectory=""))
        control.assert_not_called()
        self.assertEqual(receipt["reason"], "staging_enrollment_required")

    def test_transport_boundary_denies_other_operations_targets_and_writes(self):
        row, policy, _, _ = self.enrolled()
        for method, target, write in (("compose.update", QUALIFIED_COMPOSE, False),
                                      ("compose.one", "other", False), ("compose.one", QUALIFIED_COMPOSE, True)):
            def mutate(_policy, _images, _source, call):
                return call(method, {"composeId": target}, write=write)
            with patch.object(stage, "private_qualification", side_effect=mutate):
                receipt, control = self.invoke(row, policy)
                control.assert_not_called()
                self.assertEqual(receipt["reason"], "private_qualification_mutation_refused")

    def test_read_only_comparison_keeps_secrets_out_of_the_result(self):
        row, policy, _, images = self.enrolled()
        result, calls = self.qualify(row, policy, images)
        self.assertEqual(calls, [("compose.one", False, {"composeId": QUALIFIED_COMPOSE})])
        self.assertEqual(result, dict(installedSource=OLD, candidateSource=OLD, candidateRelation="same_release",
                                      baseline="bootstrap", readOnly=True))
        self.assertEqual(list(self.journal.parent.iterdir()), [])
        encoded = json.dumps(result)
        self.assertNotIn("not shown", encoded)
        self.assertNotIn("postgres://", encoded)
        self.assertNotIn("compose.update", inspect.getsource(stage.private_qualification))
        self.assertNotIn("compose.deploy", inspect.getsource(stage.private_qualification))

    def test_new_publisher_requires_proven_ancestry_and_unchanged_enrollment(self):
        row, policy, pins, _ = self.enrolled()
        with patch.object(stage, "run_tool", return_value=b"") as git:
            result, calls = self.qualify(row, policy, self.images, NEW)
            git.assert_called_once_with(["git", "merge-base", "--is-ancestor", OLD, NEW], timeout=30)
            self.assertEqual(len(calls), 1)
            self.assertEqual(result, dict(installedSource=OLD, candidateSource=NEW, baseline="bootstrap",
                                          candidateRelation="newer_publisher", readOnly=True))
            for key, value in (("GIT_SHA", NEW), ("API_IMAGE", image("api", "9")), ("WEB_IMAGE", image("web", "9"))):
                with self.subTest(key=key), self.assertRaisesRegex(stage.OpsError, "enrolled_baseline_drift"):
                    changed = row["env"].replace(f"{key}={pins[key]}", f"{key}={value}")
                    self.qualify(dict(row, env=changed), policy, self.images, NEW)
        with patch.object(stage, "run_tool", side_effect=stage.OpsError("operation_command_failed")):
            with self.assertRaisesRegex(stage.OpsError, "installed_ancestry_unverified"):
                self.qualify(row, policy, self.images, NEW)

    def test_completed_installation_uses_its_tag_and_pins_instead_of_bootstrap(self):
        row, policy, _, _ = self.enrolled()
        # Exercise the actual installer's journal format using the local fake service.
        self.assertEqual(self.promote(), "installed")
        row.update(branch=self.row["branch"], env=self.row["env"])
        before = {p: p.read_bytes() for p in self.journal.parent.iterdir()}
        tag = "refs/tags/" + stage.TAG_PREFIX + NEW
        shadow = "refs/remotes/origin/" + stage.TAG_PREFIX + NEW
        resolved = (tag + " commit " + NEW + "\n").encode()
        with patch.object(stage, "run_tool", side_effect=[resolved, TREE.encode()] * 2) as git:
            result, _ = self.qualify(row, policy, self.images, NEW)
            self.assertEqual(result, dict(installedSource=NEW, candidateSource=NEW, baseline="journal",
                                          candidateRelation="same_release", readOnly=True))
            git.assert_any_call(["git", "for-each-ref", "--format=%(refname) %(objecttype) %(objectname)",
                                 tag, shadow], timeout=30)
            git.assert_called_with(["git", "rev-parse", "--verify", NEW + "^{tree}"], timeout=30)
            with self.assertRaisesRegex(stage.OpsError, "enrolled_baseline_drift"):
                self.qualify(dict(row, branch="main"), policy, self.images, NEW)
        self.assertEqual(before, {p: p.read_bytes() for p in self.journal.parent.iterdir()})
        with patch.object(stage, "run_tool", side_effect=[resolved, OLD.encode()]):
            with self.assertRaisesRegex(stage.OpsError, "installed_tree_mismatch"):
                self.qualify(row, policy, self.images, NEW)

    def test_missing_moved_annotated_or_shadowed_tag_prevents_control_plane_lookup(self):
        row, policy, _, _ = self.enrolled()
        self.assertEqual(self.promote(), "installed")
        tag = "refs/tags/" + stage.TAG_PREFIX + NEW
        shadow = "refs/remotes/origin/" + stage.TAG_PREFIX + NEW
        for refs in ("", tag + " commit " + OLD, tag + " tag " + OLD,
                     shadow + " commit " + NEW + "\n" + tag + " commit " + NEW):
            with self.subTest(refs=refs), patch.object(stage, "run_tool", return_value=refs.encode()):
                receipt, control = self.invoke(row, policy)
                control.assert_not_called()
                self.assertEqual(receipt["reason"], "installed_tag_mismatch")

    def test_uncertain_journal_never_falls_back_to_bootstrap(self):
        row, policy, _, _ = self.enrolled()
        self.assertEqual(self.promote(), "installed")
        completed = stage.read_json(self.journal)
        for updates, error in (({"phase": "queue-intent"}, "unfinished_promotion_requires_reconciliation"),
                               ({"branch": "main"}, "invalid_installed_baseline"),
                               ({"deploymentId": "other"}, "installed_record_mismatch")):
            with self.subTest(updates=updates):
                stage.atomic_json(self.journal, {**completed, **updates})
                receipt, control = self.invoke(row, policy)
                control.assert_not_called()
                self.assertEqual(receipt["reason"], error)
        self.journal.unlink()
        receipt, control = self.invoke(row, policy)
        control.assert_not_called()
        self.assertEqual(receipt["reason"], "missing_promotion_journal")

    def test_journal_is_rechecked_after_private_lookup(self):
        row, policy, _, images = self.enrolled()
        def racing_lookup(*args, **kwargs):
            stage.atomic_json(self.journal, {"phase": "config-intent"})
            return row
        with patch.dict("os.environ", DOKPLOY_STAGING_COMPOSE_ID=QUALIFIED_COMPOSE,
                        DOKPLOY_ORIGIN=self.ORIGIN):
            with self.assertRaisesRegex(stage.OpsError, "unfinished_promotion_requires_reconciliation"):
                stage.private_qualification(policy, images, OLD, racing_lookup)

    def test_missing_flag_malformed_response_and_drift_fail_closed(self):
        row, policy, _pins, images = self.enrolled()
        row["env"] = "\n".join(line for line in row["env"].splitlines() if not line.startswith("OPERATOR_MFA_REQUIRED=")) + "\n"
        with self.assertRaisesRegex(stage.OpsError, "explicit_realm_and_operator_policy_required"):
            self.qualify(row, policy, images)
        row, policy, _pins, images = self.enrolled()
        with self.assertRaisesRegex(stage.OpsError, "staging_target_mismatch"):
            self.qualify([], policy, images)
        row, policy, _pins, images = self.enrolled()
        row["composeId"] = "other"
        with self.assertRaisesRegex(stage.OpsError, "staging_target"):
            self.qualify(row, policy, images)
        row, policy, _pins, images = self.enrolled()
        images["web"]["reference"] = image("web", "8")
        with self.assertRaisesRegex(stage.OpsError, "same_source_different_publication"):
            self.qualify(row, policy, images)


if __name__ == "__main__":
    unittest.main()
