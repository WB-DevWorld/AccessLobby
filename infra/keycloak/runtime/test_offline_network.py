from pathlib import Path
import subprocess
import unittest


class OfflineNetworkTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(__file__).parent
        self.script = self.directory / "assert-offline-network.sh"

    def test_kernel_network_namespace_is_accepted(self):
        result = subprocess.run(["unshare", "--user", "--map-root-user", "--net", "bash", str(self.script)],
                                capture_output=True, text=True)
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
        self.assertIn("RUN --network=none ACCESSLOBBY_OWNED_RUNTIME_BUILD=1", stage)
        self.assertIn('bash "$inputs/assert-offline-network.sh"', installer)
        self.assertIn("/usr/bin/apt-get --yes --no-remove", installer)
        apt_command = next(line for line in installer.splitlines() if "/usr/bin/apt-get" in line and not line.lstrip().startswith("#"))
        self.assertNotIn("--no-download", apt_command)
        self.assertIn("--no-install-recommends", installer)
        self.assertIn("sha256sum --strict --check", installer)
        self.assertIn('cmp --silent "$inputs/expected-packages.tsv"', installer)
        self.assertNotIn("--ignore-missing", installer)
        self.assertNotIn("APT::Sandbox::User", installer)
        package_downloads = [line for line in (self.directory / "packages.Dockerfile").read_text().splitlines() if line.startswith("ADD ")]
        self.assertEqual(len(package_downloads), 117)
        self.assertTrue(all("--chmod=0644 --checksum=sha256:" in line for line in package_downloads))


if __name__ == "__main__":
    unittest.main()
