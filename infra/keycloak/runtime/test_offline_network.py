from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock


_UNPRIVILEGED_NAMESPACE = ("/usr/bin/unshare", "--user", "--map-root-user", "--net")
_PRIVILEGED_NAMESPACE = ("/usr/bin/sudo", "-n", "/usr/bin/unshare", "--net")
_CAPABILITY_REFUSALS = frozenset({
    "unshare: write failed /proc/self/uid_map: Operation not permitted",
    "unshare: unshare failed: Operation not permitted",
})


def run_guard_in_kernel_namespace(script, runner=None):
    runner = subprocess.run if runner is None else runner

    def invoke(command):
        return runner(command, capture_output=True, text=True, timeout=10,
                      env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"})

    prefix = _UNPRIVILEGED_NAMESPACE
    probe = invoke([*prefix, "--", "/bin/true"])
    if probe.returncode != 0:
        # Only a separately observed kernel capability refusal permits sudo.
        # Syntax errors, signals, unexpected output and guard errors never do.
        if probe.returncode != 1 or probe.stdout or probe.stderr.strip() not in _CAPABILITY_REFUSALS:
            raise AssertionError("unprivileged namespace probe failed: " + probe.stderr[:300])
        prefix = _PRIVILEGED_NAMESPACE
        probe = invoke([*prefix, "--", "/bin/true"])
        if probe.returncode != 0:
            raise AssertionError("privileged namespace probe failed: " + probe.stderr[:300])
    # This always runs the real guard against the actual new namespace's /proc.
    # A failure here is final, never another reason to switch execution paths.
    result = invoke([*prefix, "--", "/bin/bash", str(script)])
    if result.returncode != 0:
        raise AssertionError("kernel namespace guard failed: " + result.stderr[:300])
    return result


class NamespaceSelectionTests(unittest.TestCase):
    @staticmethod
    def result(code=0, stderr="", stdout=""):
        return subprocess.CompletedProcess([], code, stdout=stdout, stderr=stderr)

    def test_observed_uid_map_refusal_uses_fixed_noninteractive_sudo(self):
        runner = Mock(side_effect=[self.result(1, "unshare: write failed /proc/self/uid_map: Operation not permitted\n"),
                                   self.result(), self.result()])
        script = Path(__file__).parent / "assert-offline-network.sh"
        run_guard_in_kernel_namespace(script, runner)
        self.assertEqual([call.args[0] for call in runner.call_args_list], [
            [*_UNPRIVILEGED_NAMESPACE, "--", "/bin/true"],
            [*_PRIVILEGED_NAMESPACE, "--", "/bin/true"],
            [*_PRIVILEGED_NAMESPACE, "--", "/bin/bash", str(script)],
        ])

    def test_arbitrary_probe_failure_never_requests_sudo(self):
        runner = Mock(return_value=self.result(1, "unshare: unrecognized option"))
        with self.assertRaisesRegex(AssertionError, "unprivileged namespace probe failed"):
            run_guard_in_kernel_namespace(Path("/unused-guard"), runner)
        self.assertEqual(runner.call_count, 1)

    def test_signal_failure_is_not_a_capability_refusal(self):
        runner = Mock(return_value=self.result(-9, "unshare: unshare failed: Operation not permitted"))
        with self.assertRaisesRegex(AssertionError, "unprivileged namespace probe failed"):
            run_guard_in_kernel_namespace(Path("/unused-guard"), runner)
        self.assertEqual(runner.call_count, 1)

    def test_guard_failure_is_final_without_privileged_retry(self):
        runner = Mock(side_effect=[self.result(), self.result(1, "runtime_package_network_not_offline\n")])
        with self.assertRaisesRegex(AssertionError, "kernel namespace guard failed"):
            run_guard_in_kernel_namespace(Path("/unused-guard"), runner)
        self.assertEqual(runner.call_count, 2)

    def test_sudo_capability_failure_cannot_be_reported_as_acceptance(self):
        runner = Mock(side_effect=[self.result(1, "unshare: unshare failed: Operation not permitted"),
                                   self.result(1, "sudo: a password is required")])
        with self.assertRaisesRegex(AssertionError, "privileged namespace probe failed"):
            run_guard_in_kernel_namespace(Path("/unused-guard"), runner)
        self.assertEqual(runner.call_count, 2)


class OfflineNetworkTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(__file__).parent
        self.script = self.directory / "assert-offline-network.sh"

    def test_kernel_network_namespace_is_accepted(self):
        result = run_guard_in_kernel_namespace(self.script)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(result.stdout)

    def test_current_connected_namespace_is_refused(self):
        names = [line.split(":", 1)[0].strip() for line in Path("/proc/net/dev").read_text().splitlines()[2:]]
        result = subprocess.run(["bash", str(self.script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0 if names == ["lo"] else 1)
        if names != ["lo"]:
            self.assertEqual(result.stderr.strip(), "runtime_package_network_not_offline")

    def test_package_stage_preserves_kernel_offline_and_input_contract(self):
        stage = (self.directory / "final-stages.Dockerfile").read_text()
        installer = (self.directory / "install-runtime-packages.sh").read_text()
        verifier = (self.directory / "verify-runtime-debs.sh").read_text()
        self.assertIn("RUN --network=none ACCESSLOBBY_OWNED_RUNTIME_BUILD=1", stage)
        self.assertIn('bash "$inputs/assert-offline-network.sh"', installer)
        self.assertIn("/usr/bin/apt-get --yes --no-remove", installer)
        apt_command = next(line for line in installer.splitlines() if "/usr/bin/apt-get" in line and not line.lstrip().startswith("#"))
        self.assertNotIn("--no-download", apt_command)
        self.assertIn("--no-install-recommends", installer)
        self.assertIn('bash "$inputs/verify-runtime-debs.sh"', installer)
        self.assertIn("verify-runtime-debs.sh", stage)
        self.assertIn("sha256sum --strict --check", verifier)
        self.assertIn('cmp --silent "$inputs/expected-packages.tsv"', installer)
        self.assertNotIn("--ignore-missing", installer)
        self.assertNotIn("APT::Sandbox::User", installer)
        package_stage = (self.directory / "packages.Dockerfile").read_text()
        self.assertNotIn("ADD ", package_stage)
        self.assertIn("COPY --from=source_build_inputs runtime-debs/ /debs/", package_stage)


if __name__ == "__main__":
    unittest.main()
