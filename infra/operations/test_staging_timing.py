import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import promote_staging as release
import staging_autoinstall as auto
import staging_timing as timing
from ops_core import OpsError

NEW, OLD = "2" * 40, "1" * 40
WORKFLOWS = Path(__file__).resolve().parents[2] / ".github" / "workflows"
QUIET = {name: {"result": "no_failure_observed", "samples": 9, "outages": []} for name in timing.probe_downtime.SURFACES}


def images(source):
    return {role: {"reference": f"ghcr.io/wb-devworld/accesslobby-{role}@sha256:" + source[0] * 64} for role in release.KEYS}


class TimingTests(unittest.TestCase):
    def setUp(self):
        settings = {"WEB_BASE_URL": release.WEB, "OIDC_ISSUER": release.ISSUER,
                    "IAM_PUBLIC_ORIGIN": release.ISSUER.split("/realms/")[0],
                    **{key: "true" for key in release.POLICY_FLAGS}, **auto.pins_for(NEW, images(NEW))}
        self.row = {"composeId": "service", "composeType": "docker-compose", "composePath": "compose.dokploy.yaml",
                    "autoDeploy": False, "isolatedDeployment": False, "composeStatus": "done", "sourceType": "git",
                    "customGitUrl": "https://github.com/WB-DevWorld/AccessLobby.git",
                    "env": "\n".join(f"{key}={value}" for key, value in settings.items())}
        self.order = []
        self.gates = {"refs": Mock(), "evidence": images, "tag": Mock(), "pair": Mock(),
                      "wait": lambda *_: self.order.append("wait"),
                      "measure": lambda case, call, target, source, found: self.order.append((case, source)) or {}}

    def run_mode(self, mode, previous=None):
        timing.run(mode, lambda name, params: self.row, "service", NEW, previous, **self.gates)
        return self.order

    def test_no_change_deploys_the_installed_release_once(self):
        self.assertEqual(self.run_mode("no-change"), [("no_change", NEW)])

    def test_rollback_always_goes_forward_again(self):
        self.assertEqual(self.run_mode("rollback", OLD), [("rollback", OLD), "wait", ("change", NEW)])
        self.gates["pair"].assert_called_once_with(OLD, NEW)

    def test_nothing_is_deployed_unless_every_gate_passes(self):
        for gate in ("refs", "tag", "pair"):
            with self.subTest(gate), self.assertRaises(OpsError):
                with patch.dict(self.gates, {gate: Mock(side_effect=OpsError("refused"))}):
                    self.run_mode("rollback", OLD)
        with self.assertRaisesRegex(OpsError, "previous_release_required"):
            self.run_mode("rollback")
        self.row["env"] = self.row["env"].replace("GIT_SHA=" + NEW, "GIT_SHA=" + OLD)
        with self.assertRaisesRegex(OpsError, "current_main_must_be_installed_first"):
            self.run_mode("no-change")
        self.assertEqual(self.order, [])

    def test_waits_for_an_unconfirmed_step_back_but_not_forever(self):
        with patch.object(release, "idle_deployment_boundary", side_effect=[OpsError("competing_deployment")] * 2 + [[]]) as idle:
            timing.settle(None, "service", pause=0)
            self.assertEqual(idle.call_count, 3)
        with patch.object(release, "idle_deployment_boundary", side_effect=OpsError("competing_deployment")) as idle:
            timing.settle(None, "service", limit=0, pause=0)
            self.assertEqual(idle.call_count, 1)

    def test_failed_deployment_is_recorded_with_its_downtime(self):
        deploy = Mock(side_effect=OpsError("dokploy_deployment_failed"))
        row = timing.leg("rollback", lambda name, params: self.row, "service", OLD, images(OLD), deploy=deploy,
                         probe=lambda: lambda: QUIET, clock=iter([0, 61.4]).__next__)
        self.assertEqual((row["status"], row["reason"], row["seconds"], row["surfaces"]),
                         ("failed", "dokploy_deployment_failed", 61, QUIET))
        self.assertEqual(deploy.call_args.args[4]["GIT_SHA"], OLD)
        self.assertIn("| rollback | `1111111` | dokploy_deployment_failed | 61 s |",
                      timing.markdown({"mode": "rollback", "runs": [row]}))


class ReversiblePairTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(work.name)
        self.git("init", "-q", "-b", "main")
        self.ancient, self.first = self.commit("notes"), self.commit("notes")
        self.second = self.commit("apps/web/page")

    def git(self, *args):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                              check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, name):
        path = Path(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text((path.read_text() if path.exists() else "") + "x")
        self.git("add", "-A")
        self.git("commit", "-qm", name)
        return self.git("rev-parse", "HEAD")

    def refused(self, previous, installed, oldest, reason="release_pair_not_reversible"):
        with self.assertRaisesRegex(OpsError, reason):
            timing.reversible(previous, installed, oldest)

    def test_only_a_newer_compatible_pair_is_accepted(self):
        timing.reversible(self.first, self.second, self.first)
        self.refused(self.ancient, self.second, self.first)
        self.refused(self.second, self.first, self.ancient)
        self.refused(self.second, self.second, self.ancient, "previous_release_required")
        self.refused(self.first, self.second, "unset", "oldest_reversible_release_not_set")

    def test_shared_state_must_be_identical(self):
        for path in ("infra/keycloak/realm", "infra/iam-gateway/conf", "compose.dokploy.yaml",
                     "infra/compose.production.yaml", "apps/api/migrations/030.sql"):
            before = self.git("rev-parse", "HEAD")
            with self.subTest(path):
                self.refused(before, self.commit(path), self.first)

    def test_tag_must_name_the_commit_without_a_branch_in_its_place(self):
        with self.assertRaisesRegex(OpsError, "release_tag_required"):
            timing.pinned(self.first)
        self.git("tag", release.TAG_PREFIX + self.first, self.first)
        timing.pinned(self.first)
        self.git("update-ref", "refs/remotes/origin/" + release.TAG_PREFIX + self.first, self.second)
        with self.assertRaisesRegex(OpsError, "release_tag_required"):
            timing.pinned(self.first)

    def test_newest_publication_is_used(self):
        for run in ("9/1", "10/1", "10/2"):
            self.commit(f"releases/{self.first}/{run}/release-identity.json")
        self.git("update-ref", timing.EVIDENCE, "HEAD")
        with patch.object(release, "release_data", side_effect=lambda data, *_: data), \
                patch.object(timing, "parse", side_effect=lambda raw: raw), \
                patch.object(timing, "git", wraps=timing.git) as git:
            timing.published(self.first)
        self.assertIn("/10/2/", git.call_args_list[-2].args[1] + git.call_args_list[-1].args[1])
        with self.assertRaisesRegex(OpsError, "published_evidence_required"):
            timing.published(self.second)


class TimingWorkflowTests(unittest.TestCase):
    def test_manual_main_only_and_behind_the_install_lock(self):
        text = (WORKFLOWS / "staging-deploy-timing.yml").read_text()
        lock = "group: accesslobby-existing-dokploy-staging\n      cancel-in-progress: false"
        self.assertIn(lock, text)
        self.assertIn(lock, (WORKFLOWS / "promote-staging.yml").read_text())
        self.assertIn("on:\n  workflow_dispatch:\n", text)
        self.assertIn("github.ref == 'refs/heads/main'", text)
        self.assertNotIn(": write", text)
        self.assertNotIn("${{ inputs", text.split("run: |")[-1])
        ready, timed = text.split("\n  timing:\n")
        # Joining the lock could cancel a waiting install, so check first, outside it.
        self.assertNotIn("concurrency:", ready)
        self.assertIn("needs: ready", timed)
        for part in (ready, timed.split("DOKPLOY_API_KEY")[0]):
            self.assertIn("run: bash infra/operations/main_is_quiet.sh", part)


if __name__ == "__main__":
    unittest.main()
