"""A native-fixture refusal must retain its report before Docker is available."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class NativeFixtureReportTests(unittest.TestCase):
    def test_relative_report_path_preserves_preflight_refusal_without_docker(self):
        script = Path(__file__).absolute().with_name('ci_native_postgres_inspection.py')
        with tempfile.TemporaryDirectory(prefix='owned-native-report-') as temporary:
            directory = Path(temporary)
            directory.chmod(0o700)
            result = subprocess.run([sys.executable, '-B', str(script), '--container', '0' * 64,
                                     '--output', 'report.json'], cwd=directory,
                                    env={**os.environ, 'CI': 'false', 'GITHUB_ACTIONS': 'false'},
                                    capture_output=True, text=True, timeout=5, check=False)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stderr, '')
            report = json.loads((directory / 'report.json').read_bytes())
            self.assertIs(report['passed'], False)
            self.assertEqual(report['failure'], 'github_ci_environment_required')
            self.assertEqual(report['failureStage'], 'preflight')
            self.assertIs(report['nativeProductionRunnerExercised'], False)
            self.assertIs(report['cleanup']['passed'], True)
            self.assertIs(report['databaseRestored'], False)


if __name__ == '__main__':
    unittest.main()
