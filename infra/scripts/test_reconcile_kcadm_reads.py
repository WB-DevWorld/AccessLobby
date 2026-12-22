"""The realm reconciler reuses identical reads until a write, and keeps JVM output out of parsed text."""
from pathlib import Path
import re
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = (ROOT / "infra/keycloak/reconcile-realm.sh").read_text()
LIVE_GUARDS = ("identity-provider/instances", "components")


def repeated_reads(calls):
    """Identical reads the engine answered twice with no write in between."""
    seen, repeats = set(), []
    for call in calls:
        if call["args"][:1] != ["get"]:
            seen.clear()
            continue
        key = tuple(call["args"])
        if key in seen and call["path"] not in LIVE_GUARDS:
            repeats.append(key)
        seen.add(key)
    return repeats


class ReconcilerReadTests(unittest.TestCase):
    def test_converged_run_reads_each_thing_once_between_writes(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(repeated_reads(calls), [])

    def test_reads_after_a_write_reach_the_engine(self):
        # The realm settings are written, then read back: the readback must be live.
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        realm_update = next(i for i, call in enumerate(calls)
                            if call["command"] == "update" and call["path"] == "realms/accesslobby-first-party")
        later = [call for call in calls[realm_update + 1:]
                 if call["args"][:2] == ["get", "realms/accesslobby-first-party"]]
        self.assertTrue(later, "realm settings must be read back after the update")

    def test_provider_guard_reads_the_engine_each_time(self):
        result, calls = run_reconciliation(self, providersAfter='[{"alias":"private-provider-details"}]')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(sum(call["path"] == "identity-provider/instances" for call in calls), 2)
        for guard in LIVE_GUARDS:
            self.assertRegex(SCRIPT, r"=\$\(kcadm_live get " + re.escape(guard))

    def test_step_settings_come_from_one_export_between_writes(self):
        # A converged realm: every step setting is answered by the export, so
        # none is read on its own, and the export runs once per write at most.
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("sign_in_changes=0", result.stdout)
        self.assertEqual([c for c in calls if c["path"].startswith("authentication/config/")
                          and c["args"][0] == "get"], [])
        exports, since_write = 0, 0
        for call in calls:
            if call["path"].endswith("/partial-export"):
                exports += 1
                since_write += 1
                self.assertEqual(since_write, 1, "one export between writes")
            elif call["args"][0] != "get":
                since_write = 0
        self.assertGreaterEqual(exports, 1)

    def test_without_the_export_each_setting_is_read_and_checked_as_before(self):
        for state in ({"exportExit": 1}, {"exportMasked": "all"}):
            with self.subTest(state=state):
                result, calls = run_reconciliation(self, **state)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("sign_in_changes=0", result.stdout)
                singles = [c for c in calls if c["path"].startswith("authentication/config/") and c["args"][0] == "get"]
                self.assertTrue(singles, "settings the export does not give are read one by one")
                self.assertEqual(repeated_reads(calls), [])

    def test_jvm_messages_stay_out_of_parsed_output(self):
        options = re.search(r'kcadm_jvm_options="([^"]+)"', SCRIPT).group(1).split()
        self.assertIn("-Xlog:disable", options)
        self.assertIn("-Xlog:all=warning:stderr", options)
        self.assertIn("-XX:SharedArchiveFile=$kcadm_config_dir/kcadm.jsa", options)
        self.assertNotRegex(SCRIPT, r'"\$kcadm" (?!"\$@" --config)')


if __name__ == "__main__":
    unittest.main()
