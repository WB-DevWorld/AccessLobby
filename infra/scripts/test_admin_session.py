"""The realm reconciler sends its admin commands to one Java process, and does without it if it must."""
from pathlib import Path
import sys
import tempfile
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
JAVA_SOURCE = (ROOT / "infra/keycloak/admin-session/AdminSession.java").read_text()

# Speaks the helper's protocol, and answers each command with the stand-in for kcadm.sh.
JAVA = """#!{python}
import os, pathlib, subprocess, sys
folder = pathlib.Path(sys.argv[-1])
log = pathlib.Path(os.environ["SESSION_LOG"])
stop_after = int(os.environ.get("SESSION_STOPS_AFTER", "-1"))
def text():
    value = b""
    while (read := sys.stdin.buffer.read(1)) != b"\\0":
        if not read: sys.exit(0)
        value += read
    return value
while True:
    command = [text() for _ in range(int(text()))]
    if stop_after == 0: sys.exit(1)
    stop_after -= 1
    answer = subprocess.run([os.environ["SESSION_KCADM"], *command], capture_output=True)
    (folder / "out").write_bytes(answer.stdout)
    (folder / "err").write_bytes(answer.stderr)
    with log.open("a") as stream: stream.write("command\\n")
    print(answer.returncode, flush=True)
"""


class AdminSessionTests(unittest.TestCase):
    def reconcile(self, session=True, stops_after=None, **changes):
        """Run the real script. Returns (result, calls, how many commands the session answered)."""
        with tempfile.TemporaryDirectory(prefix="admin-session-") as directory:
            home = Path(directory)
            java = home / "bin/java"
            java.parent.mkdir()
            java.write_text(JAVA.format(python=sys.executable))
            java.chmod(0o700)
            log = home / "session.log"
            environment = {"JAVA_HOME": str(home), "SESSION_LOG": str(log)}
            if stops_after is not None:
                environment["SESSION_STOPS_AFTER"] = str(stops_after)
            result, calls = run_reconciliation(self, environment, admin_session=session, **changes)
            return result, calls, len(log.read_text().splitlines()) if log.exists() else 0

    def test_the_session_answers_every_command_with_the_same_result(self):
        for changes in ({}, {"requiredActions": []}):
            with self.subTest(changes=changes):
                plain, plain_calls, unused = self.reconcile(session=False, **changes)
                shared, shared_calls, answered = self.reconcile(**changes)
                self.assertEqual((plain.returncode, unused), (0, 0), plain.stderr)
                self.assertEqual(shared.returncode, 0, shared.stderr)
                self.assertEqual(shared.stdout, plain.stdout)
                self.assertEqual([(c["command"], c["path"]) for c in shared_calls],
                                 [(c["command"], c["path"]) for c in plain_calls])
                self.assertEqual(answered, len(shared_calls))

    def test_a_refusal_is_still_a_refusal(self):
        result, _, answered = self.reconcile(providers='[{"alias":"private-provider-details"}]')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Own-authentication policy refused", result.stderr)
        self.assertGreater(answered, 0)

    def test_a_session_that_stops_does_not_stop_the_job(self):
        for commands in (0, 5):
            with self.subTest(commands=commands):
                result, calls, answered = self.reconcile(stops_after=commands)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(answered, commands)
                self.assertGreater(len(calls), commands)

    def test_connections_and_output_are_new_for_every_command(self):
        # kcadm leaves some answers unread, and then the third command would wait for ever.
        self.assertIn("HttpUtil.clearHttpClient();", JAVA_SOURCE)
        self.assertIn("System.setErr(log);", JAVA_SOURCE)


if __name__ == "__main__":
    unittest.main()
