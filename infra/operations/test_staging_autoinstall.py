import copy
from datetime import datetime, timezone
import unittest
from unittest.mock import Mock, patch

import promote_staging as release
import staging_autoinstall as auto
from ops_core import OpsError

OLD, NEW = "1" * 40, "2" * 40
NOW = datetime(2026, 12, 21, 20, 0, tzinfo=timezone.utc)


def image(role, value):
    return "ghcr.io/wb-devworld/accesslobby-" + role + "@sha256:" + value * 64


class AutoInstallTests(unittest.TestCase):
    def setUp(self):
        self.images = {role: {"reference": image(role, "9")} for role in release.KEYS}
        settings = {"WEB_BASE_URL": release.WEB, "OIDC_ISSUER": release.ISSUER,
                    "IAM_PUBLIC_ORIGIN": release.ISSUER.split("/realms/")[0], "GIT_SHA": OLD,
                    "SESSION_SECRET": "not-shown", **{key: "true" for key in release.POLICY_FLAGS},
                    "OPERATOR_MFA_REQUIRED": "false",
                    **{key: image(role, "1") for role, key in release.KEYS.items()}}
        self.row = {"composeId": "service-id", "appName": "app", "composeType": "docker-compose", "sourceType": "git",
                    "customGitUrl": "https://github.com/WB-DevWorld/AccessLobby.git", "customGitBranch": "main",
                    "composePath": "./compose.dokploy.yaml", "autoDeploy": False, "isolatedDeployment": False,
                    "composeStatus": "done", "env": "\n".join(f"{k}={v}" for k, v in settings.items()),
                    "backups": [{"backupId": name + "-backup", "serviceName": name, "enabled": True,
                                 "databaseType": "postgres", "deployments": []} for name in auto.DATABASES]}
        self.rows, self.posts, self.backup_status = [], [], "done"
        self.containers = [{"name": "app-iam-1", "state": "running"}, {"name": "app-migrate-1", "state": "exited"}]
        self.refs, self.ancestor, self.check = Mock(), Mock(), Mock()

    def call(self, name, params, *, write=False, timeout=15):
        if write:
            self.posts.append(name)
        if name == "compose.one":
            return copy.deepcopy(self.row)
        if name in ("patch.byEntityId", "deployment.queueList"):
            return []
        if name == "docker.getContainersByAppNameMatch":
            self.assertEqual(params, {"appName": "app", "appType": "docker-compose"})
            return self.containers
        if name == "deployment.allByCompose":
            return list(self.rows)
        if name == "backup.manualBackupCompose":
            for backup in self.row["backups"]:
                if backup["backupId"] == params["backupId"]:
                    backup["deployments"].append({"status": self.backup_status, "createdAt": "2026-12-21T20:00:05.000Z"})
            return True
        if name == "compose.update":
            self.row.update(params)
            return self.row
        if name == "compose.deploy":
            self.rows.append({"deploymentId": "new", "composeId": "service-id", "status": "done",
                              "description": "Commit: " + NEW})
            return {"success": True, "composeId": "service-id"}
        self.fail(name)

    def install(self, call=None):
        return auto.install(call or self.call, "service-id", NEW, self.images, refs=self.refs, ancestor=self.ancestor,
                            backup=lambda c, i: auto.back_up(c, i, now=lambda: NOW), check=self.check)

    def test_backs_up_both_databases_then_pins_every_image_and_deploys_once(self):
        before, _ = release.dotenv(self.row["env"], {})
        self.assertEqual(self.install(), "installed")
        self.assertEqual(self.posts, ["backup.manualBackupCompose"] * 2 + ["compose.update", "compose.deploy"])
        after, _ = release.dotenv(self.row["env"], {})
        self.assertEqual({k for k in after if before.get(k) != after[k]}, {"GIT_SHA", *auto.PINS, *auto.SWITCHES})
        self.assertEqual({k: after[k] for k in auto.SWITCHES}, auto.SWITCHES)
        self.assertEqual(self.row["customGitBranch"], release.TAG_PREFIX + NEW)
        self.check.assert_called_once_with(NEW)
        self.assertEqual(self.install(), "already-installed")
        self.assertEqual(len(self.posts), 4)

    def test_a_new_switch_is_added_once_and_every_other_line_stays(self):
        for end in ("", "\n"):
            with self.subTest(end=end):
                self.setUp()
                self.row["env"] += end
                before = self.row["env"].splitlines()
                self.assertEqual(self.install(), "installed")
                after = self.row["env"].splitlines()
                self.assertEqual(after[len(before):], ["APPLICATION_MOVES_ENABLED=true", "FINISHED_RECORD_REMOVAL_ENABLED=true"])
                self.assertEqual(self.row["env"].endswith("\n"), bool(end))
                self.assertIn("SESSION_SECRET=not-shown", after)
                self.assertEqual(auto.add_missing_switches(self.row["env"]), self.row["env"])

    def test_sign_in_check_accounts_are_cleaned_and_checked(self):
        self.assertEqual(auto.sign_in_check_accounts("a@example.test,"), "a@example.test")
        self.assertEqual(auto.sign_in_check_accounts(" a@example.test , b@example.test "), "a@example.test,b@example.test")
        self.assertEqual(auto.sign_in_check_accounts(None), "")
        self.assertEqual(auto.sign_in_check_accounts(","), "")
        for value in ("a b", "a=b", "a\nb", "a;b"):
            with self.subTest(value=value), self.assertRaisesRegex(OpsError, "sign_in_check_accounts_invalid"):
                auto.sign_in_check_accounts(value)

    def test_sign_in_check_accounts_reach_the_service_as_a_switch(self):
        with patch.dict(auto.SWITCHES, {"IAM_SIGN_IN_CHECK_ACCOUNTS": "a@example.test,b@example.test"}):
            self.assertEqual(self.install(), "installed")
            self.assertIn("IAM_SIGN_IN_CHECK_ACCOUNTS=a@example.test,b@example.test", self.row["env"].splitlines())

    def test_a_switch_set_to_another_value_is_replaced_not_repeated(self):
        self.row["env"] += "\nAPPLICATION_MOVES_ENABLED=false"
        self.assertEqual(self.install(), "installed")
        self.assertEqual(self.row["env"].count("APPLICATION_MOVES_ENABLED="), 1)
        self.assertIn("APPLICATION_MOVES_ENABLED=true", self.row["env"].splitlines())

    def test_failed_or_missing_backup_stops_before_any_change(self):
        self.backup_status = "error"
        with self.assertRaisesRegex(OpsError, "database_backup_failed"):
            self.install()
        self.row["backups"].pop()
        with self.assertRaisesRegex(OpsError, "database_backups_required"):
            self.install()
        self.assertNotIn("compose.update", self.posts)

    def test_only_the_staging_service_in_its_reviewed_shape_is_accepted(self):
        good = copy.deepcopy(self.row)
        for change in ({"composeId": "other"}, {"autoDeploy": True}, {"composePath": "other.yaml"},
                       {"customGitUrl": "https://github.com/other/AccessLobby.git"},
                       {"env": good["env"].replace(release.WEB, "https://app.accesslobby.com")},
                       {"env": good["env"].replace("OPERATOR_MFA_REQUIRED=false", "OPERATOR_MFA_REQUIRED=")}):
            with self.subTest(change=list(change)):
                self.row = {**copy.deepcopy(good), **change}
                with self.assertRaises(OpsError):
                    self.install()
        self.assertEqual(self.posts, [])

    def test_newer_main_is_left_to_its_own_run(self):
        self.refs.side_effect = OpsError("stale_main_or_tag")
        self.assertEqual(self.install(), "superseded")
        self.assertEqual(self.posts, [])

    def test_never_moves_staging_to_an_older_release(self):
        self.ancestor.side_effect = OpsError("command_failed")
        with self.assertRaisesRegex(OpsError, "installed_release_is_not_an_ancestor"):
            self.install()
        self.assertEqual(self.posts, [])

    def test_running_deployment_or_manual_edit_stops_the_install(self):
        self.rows.append({"deploymentId": "by-hand", "composeId": "service-id", "status": "running"})
        with self.assertRaisesRegex(OpsError, "competing_deployment"):
            self.install()
        self.assertEqual(self.posts, [])
        self.rows.clear()

        def edited(name, params, **options):
            result = self.call(name, params, **options)
            if name == "backup.manualBackupCompose":
                self.row["env"] += "\nADDED=by-hand"
            return result
        with self.assertRaisesRegex(OpsError, "concurrent_configuration_change"):
            self.install(edited)
        self.assertNotIn("compose.update", self.posts)

    def test_leftovers_of_a_failed_install_stop_the_next_one_before_any_change(self):
        # Seen 23 December 2026: deploying over this stopped sign-in and then failed.
        self.containers.append({"name": "32c3d8769936_app-iam-1", "state": "created"})
        with self.assertRaisesRegex(OpsError, "leftover_containers_from_failed_install"):
            self.install()
        self.containers = []
        with self.assertRaisesRegex(OpsError, "containers_not_listed"):
            self.install()
        self.assertEqual(self.posts, [])

    def test_failed_deployment_is_retried_by_the_next_run(self):
        self.row["composeStatus"] = "error"
        self.row["env"] = release.dotenv(self.row["env"], {"GIT_SHA": NEW, **{
            key: self.images[role]["reference"] for role, key in release.KEYS.items()}, **auto.SWITCHES})[1]
        self.assertEqual(self.install(), "installed")

    def test_public_check_is_retried_before_failing(self):
        with patch.object(release, "public_readback", side_effect=[OpsError("x"), None]) as read:
            auto.smoke(NEW, pause=0)
            self.assertEqual(read.call_count, 2)
        with patch.object(release, "public_readback", side_effect=OpsError("x")):
            with self.assertRaisesRegex(OpsError, "public_check_failed_after_install"):
                auto.smoke(NEW, attempts=2, pause=0)


if __name__ == "__main__":
    unittest.main()
