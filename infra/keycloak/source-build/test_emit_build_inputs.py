import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr
from unittest.mock import patch

import emit_build_inputs as emitter


class AtomicInputEmissionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.cache = self.root / 'cache'
        self.output = self.root / 'inputs'
        self.source = self.root / 'source.tar.gz'
        self.maven = self.root / 'maven.zip'
        self.maven.write_bytes(b'fixture archive; never executed')
        self.pins = json.loads(emitter.MANIFEST.read_text())
        with tarfile.open(self.source, 'w:gz') as archive:
            member = tarfile.TarInfo(self.pins['source']['directory'] + '/.mvn/extensions.xml')
            body = b'<extensions/>'
            member.size = len(body)
            archive.addfile(member, io.BytesIO(body))
        self.cold = b'<extensions><!-- owned emission fixture --></extensions>'
        self.pins['coldBuild']['coldExtensionsSha256'] = hashlib.sha256(self.cold).hexdigest()
        self.manifest = self.root / 'pins.json'
        self.manifest.write_text(json.dumps(self.pins))

    def fake_packages(self, cache):
        cache.mkdir()
        result = []
        for index in range(118):
            name = f'fixture-{index:03}.deb'
            body = f'public owned fixture bytes {index}'.encode()
            (cache / name).write_bytes(body)
            result.append({'role': 'builder' if index == 117 else 'runtime',
                           'filename': name, 'bytes': len(body),
                           'sha256': hashlib.sha256(body).hexdigest(),
                           'url': 'https://fixture.invalid/' + name, 'cacheHit': False, 'attempts': 1})
        return result

    def emit(self, acquisition=None):
        with patch.object(emitter, 'MANIFEST', self.manifest), \
             patch.object(emitter, 'fetch_verified', side_effect=[self.source, self.maven]), \
             patch.object(emitter, 'cold_build_extensions', return_value=self.cold), \
             patch.object(emitter, 'acquire_all', side_effect=acquisition or self.fake_packages):
            return emitter.emit(self.cache, self.output)

    def test_complete_context_and_public_manifest_are_published_together(self):
        result = self.emit()
        self.assertTrue((self.output / 'builder-input-manifest.json').is_file())
        self.assertEqual(len(list((self.output / 'runtime-debs').iterdir())), 117)
        self.assertEqual(len(list((self.output / 'builder-debs').iterdir())), 1)
        for entry in result['files']:
            body = (self.output / entry['name']).read_bytes()
            self.assertEqual(hashlib.sha256(body).hexdigest(), entry['sha256'])
            self.assertEqual(len(body), entry['bytes'])
        self.assertIs(result['actualBuildAccepted'], False)
        self.assertIs(result['packageAcquisition']['originalBuildFailureCauseEstablished'], False)
        self.assertFalse(list(self.root.glob('.inputs-*')))

    def test_acquisition_failure_exposes_no_partial_context(self):
        def failed(cache):
            raise ValueError('owned fixture refusal')
        with self.assertRaisesRegex(ValueError, 'owned fixture refusal'):
            self.emit(failed)
        self.assertFalse(self.output.exists())
        self.assertFalse(list(self.root.glob('.inputs-*')))

    def test_change_during_staged_copy_cannot_publish_a_context(self):
        def changed(cache):
            rows = self.fake_packages(cache)
            (cache / rows[-1]['filename']).write_bytes(b'changed')
            return rows
        with self.assertRaises(ValueError):
            self.emit(changed)
        self.assertFalse(self.output.exists())
        self.assertFalse(list(self.root.glob('.inputs-*')))

    def test_existing_output_is_preserved_before_fetching(self):
        self.output.mkdir()
        marker = self.output / 'unrelated'
        marker.write_bytes(b'preserve')
        with patch.object(emitter, 'fetch_verified') as fetch:
            with self.assertRaisesRegex(ValueError, 'fresh_output'):
                emitter.emit(self.cache, self.output)
            fetch.assert_not_called()
        self.assertEqual(marker.read_bytes(), b'preserve')


class BuildContextWiringTests(unittest.TestCase):
    def test_all_actual_ci_and_publication_paths_share_new_context(self):
        for name, count in [('.github/workflows/ci.yml', 6),
                            ('.github/workflows/keycloak-theme.yml', 2),
                            ('.github/workflows/publish-iam.yml', 2)]:
            text = (emitter.ROOT / name).read_text()
            self.assertEqual(text.count('source_build_inputs='), count)
            self.assertNotIn('source_build_inputs="$RUNNER_TEMP/accesslobby-iam-source-inputs"', text)
            self.assertNotIn('source_build_inputs=${{ runner.temp }}/accesslobby-iam-source-inputs', text)
            self.assertIn('mkdir -m 0700 "$RUNNER_TEMP/accesslobby-iam-build"', text)
            self.assertEqual(text.count('name: Retain source and package acquisition evidence even before Docker'),
                             3 if name.endswith('/ci.yml') else 1)

    @unittest.skipUnless(shutil.which('docker'), 'actual image-only Compose config requires Docker')
    def test_image_only_compose_needs_no_source_input_variable(self):
        import os
        env = dict(os.environ)
        env.pop('IAM_BUILD_INPUTS_DIR', None)
        for key in ['IAM_DB_PASSWORD', 'IDENTITY_DB_PASSWORD', 'IAM_ADMIN_PASSWORD']:
            env[key] = os.urandom(24).hex()
        env['IAM_ADMIN_USERNAME'] = 'owned-build-config-fixture'
        env['IAM_IMAGE'] = 'ghcr.io/wb-devworld/accesslobby-iam@sha256:' + 'a' * 64
        result = subprocess.run(['docker', 'compose', '-f', 'infra/compose.local.yaml', 'config', '--format', 'json'],
                                cwd=emitter.ROOT, env=env, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, 'image-only Compose config failed')
        model = json.loads(result.stdout)
        self.assertEqual(model['services']['iam']['image'], env['IAM_IMAGE'])
        self.assertNotIn('source_build_inputs', model['services']['iam'].get('build', {}).get('additional_contexts', {}))


class InputFailureEvidenceTests(unittest.TestCase):
    def test_archive_failure_keeps_stage_without_private_transport_exception(self):
        for stage in ['source_archive', 'maven_archive']:
            with self.subTest(stage=stage), patch.object(emitter, 'fetch_verified',
                    side_effect=OSError('PRIVATE-PROXY-URL-AND-CREDENTIAL')):
                with self.assertRaises(emitter.ArchiveInputFailure) as caught:
                    emitter.fetch_archive({}, Path('/unused'), stage)
                self.assertEqual(caught.exception.stage, stage)
                self.assertEqual(caught.exception.reason, 'archive_transport_or_integrity_refused')
                self.assertNotIn('PRIVATE', str(caught.exception))

    def test_redirected_manifest_and_job_log_preserve_the_same_safe_failure(self):
        failures = [
            emitter.PackageAcquisitionFailure('owned-fixture.deb', 'downloaded_hash_mismatch'),
            emitter.ArchiveInputFailure('source_archive', OSError('PRIVATE-SENTINEL')),
            ValueError('PRIVATE-SENTINEL'),
        ]
        for failure in failures:
            stdout, stderr = io.StringIO(), io.StringIO()
            with self.subTest(error=type(failure).__name__), \
                 patch('sys.argv', ['emit_build_inputs.py', '--cache', '/unused-cache', '--output-dir', '/unused-output']), \
                 patch.object(emitter, 'emit', side_effect=failure), redirect_stdout(stdout), redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as stopped:
                    emitter.main()
                self.assertEqual(stopped.exception.code, 1)
            self.assertEqual(stdout.getvalue(), stderr.getvalue())
            result = json.loads(stdout.getvalue())
            self.assertEqual(result['status'], 'failed')
            self.assertIs(result['actualBuildAccepted'], False)
            self.assertNotIn('PRIVATE', stdout.getvalue())



if __name__ == '__main__':
    unittest.main()
