"""Actual CMS recovery and refusal controls; never connect or restore a database."""
import contextlib
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import backup
import recover_archive as recovery
from ops_core import OpsError, run_tool


class CmsRecoveryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix='al-cms-reader-')
        cls.root = Path(cls.directory.name)
        cls.openssl = cls.root / 'openssl'
        # The sandbox's provided binary is not root/euid-owned. Copy its actual
        # bytes into an owned protected fixture, preserving the host-tool guard.
        found = shutil.which('openssl')
        if found is None:
            raise RuntimeError('Actual OpenSSL is required for CMS reader tests')
        shutil.copyfile(found, cls.openssl); cls.openssl.chmod(0o700)
        for name in ['approved', 'other']:
            subprocess.run([str(cls.openssl), 'req', '-x509', '-newkey', 'rsa:3072', '-nodes',
                            '-days', '30', '-sha256', '-subj', '/CN=AccessLobby-owned-' + name,
                            '-keyout', str(cls.root / (name + '.key')), '-out', str(cls.root / (name + '.pem'))],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           check=True, timeout=30)
            (cls.root / (name + '.key')).chmod(0o600)
            (cls.root / (name + '.pem')).chmod(0o644)

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def setUp(self):
        self.case_dir = tempfile.TemporaryDirectory(prefix='case-', dir=self.root)
        self.addCleanup(self.case_dir.cleanup)
        self.case = Path(self.case_dir.name)
        self.ram_dir = tempfile.TemporaryDirectory(prefix='al-cms-reader-', dir='/dev/shm')
        self.addCleanup(self.ram_dir.cleanup)
        self.ram = Path(self.ram_dir.name)
        self.original = self.case / 'original.tar'
        self.cipher = self.case / 'archive.cms'
        self.content = self.case / 'protected-config'
        self.content.write_bytes(b'owned binary configuration\x00\xff\n'); self.content.chmod(0o600)
        backup.configuration_archive({'configuration_files': [{'label': 'deployment', 'path': str(self.content)}]}, self.original)
        self.certificate = self.root / 'approved.pem'
        self.plan = {'contract': recovery.INPUT, 'receipt': str(self.case / 'receipt.json'),
                     'receipt_sha256': '0' * 64, 'ciphertext': str(self.cipher),
                     'certificate': str(self.certificate), 'private_key': str(self.root / 'approved.key'),
                     'source': 'a' * 40, 'environment': 'owned-ci', 'kind': 'configuration',
                     'output': str(self.ram / 'accepted.tar'), 'openssl': str(self.openssl),
                     'max_plaintext_bytes': 1024 * 1024, 'max_ciphertext_bytes': 4 * 1024 * 1024}
        self.encrypt()

    def encrypt(self, cipher=None):
        if cipher is None:
            backup.encrypt_archive({'tools': {'openssl': str(self.openssl)},
                                    'encryption_certificate': str(self.certificate)}, self.original, self.cipher)
        else:
            run_tool([str(self.openssl), 'cms', '-encrypt', '-binary', cipher, '-outform', 'DER',
                      '-in', str(self.original), '-out', str(self.cipher), '-recip', str(self.certificate)])
        self.cipher.chmod(0o600)
        self.make_receipt()

    def make_receipt(self):
        raw = self.cipher.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        self.receipt = {'contract': 'accesslobby.operations.v1', 'task': 'backup-' + self.plan['kind'],
                        'runId': 'b' * 32, 'source': self.plan['source'], 'environment': self.plan['environment'],
                        'startedAt': '2026-12-01T12:00:00Z', 'completedAt': '2026-12-01T12:01:00Z',
                        'status': 'pass', 'remoteVerified': True, 'privateAclVerified': True,
                        'encryptionRecipientSha256': hashlib.sha256(self.certificate.read_bytes()).hexdigest(),
                        'objectKey': 'approved/' + self.plan['environment'] + '/' + self.plan['kind'] +
                                     '/20261201T120030Z-' + 'b' * 32 + '-' + digest + '.cms',
                        'ciphertextSha256': digest, 'ciphertextBytes': len(raw), 'retentionDeleted': 0}
        if self.plan['kind'] != 'configuration':
            self.receipt.update(serverVersionNum=170011, metadataObservedAt='2026-12-01T12:00:01Z')
        self.save_receipt()

    def save_receipt(self):
        raw = json.dumps(self.receipt).encode()
        Path(self.plan['receipt']).write_bytes(raw); Path(self.plan['receipt']).chmod(0o600)
        self.plan['receipt_sha256'] = hashlib.sha256(raw).hexdigest()

    def assert_no_output(self):
        self.assertFalse(Path(self.plan['output']).exists())
        self.assertEqual(list(self.ram.glob('.cms-recovery-*')), [])

    def test_actual_authenticated_source_configuration_roundtrip_and_explicit_limits(self):
        result = recovery.recover(self.plan)
        output = Path(self.plan['output'])
        self.assertTrue(result['passed'])
        self.assertEqual(output.read_bytes(), self.original.read_bytes())
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        self.assertEqual(result['plaintextSha256'], hashlib.sha256(self.original.read_bytes()).hexdigest())
        self.assertEqual(result['memberCount'], 1)
        for flag in ['trustedReceiptDigestMatched', 'ciphertextDigestMatched', 'encryptionRecipientMatched',
                     'authenticatedDecryption', 'plaintextPublished']:
            self.assertIs(result[flag], True)
        for flag in ['producerAuthenticityEstablished', 'correspondingStoresAtomic', 'databaseRestored',
                     'genuineLoginVerified', 'scheduledExecutionVerified', 'legacyArchiveAccepted',
                     'recoverabilityAccepted', 'productionReady']:
            self.assertIs(result[flag], False)
        self.assertEqual(list(self.ram.glob('.cms-recovery-*')), [])
        self.assertFalse(any(str(value) in json.dumps(result) for value in [self.root, self.ram, self.content]))

    def test_digest_and_declared_length_mismatch_refuse_before_plaintext(self):
        for change in ['digest', 'length']:
            with self.subTest(change=change):
                before = copy.deepcopy(self.receipt)
                self.receipt['ciphertextSha256' if change == 'digest' else 'ciphertextBytes'] = '0' * 64 if change == 'digest' else len(self.cipher.read_bytes()) + 1
                if change == 'digest':
                    self.receipt['objectKey'] = self.receipt['objectKey'].replace(before['ciphertextSha256'], '0' * 64)
                self.save_receipt()
                with self.assertRaises(OpsError): recovery.recover(self.plan)
                self.assert_no_output(); self.receipt = before; self.save_receipt()

    def test_matching_tampered_checksum_cannot_replace_gcm_authentication(self):
        value = bytearray(self.cipher.read_bytes()); value[-1] ^= 1; self.cipher.write_bytes(value)
        self.make_receipt()  # A supplied checksum alone must never establish authentication.
        with self.assertRaisesRegex(OpsError, 'operation_command_failed'): recovery.recover(self.plan)
        self.assert_no_output()

    def test_wrong_private_key_and_recipient_refuse_without_output(self):
        self.plan['private_key'] = str(self.root / 'other.key')
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assert_no_output()
        self.plan['private_key'] = str(self.root / 'approved.key')
        self.plan['certificate'] = str(self.root / 'other.pem')
        with self.assertRaisesRegex(OpsError, 'encryption_recipient_mismatch'): recovery.recover(self.plan)
        self.assert_no_output()

    def test_existing_passphrase_protected_key_uses_private_file_not_arguments_or_environment(self):
        passphrase_file = self.case / 'passphrase.txt'
        encrypted = self.case / 'encrypted.key'
        passphrase = secrets.token_urlsafe(32)
        passphrase_file.write_text(passphrase + '\n'); passphrase_file.chmod(0o600)
        passphrase_source = f'file:{passphrase_file}'
        encryption_command = [str(self.openssl), 'pkey', '-in', str(self.root / 'approved.key'),
                              '-aes-256-cbc', '-out', str(encrypted)]
        encryption_command.extend(['-passout', passphrase_source])
        run_tool(encryption_command)
        encrypted.chmod(0o600)
        self.plan.update(private_key=str(encrypted), key_passphrase_file=str(passphrase_file))
        calls = []
        def observe(arguments, **options):
            calls.append(arguments)
            return run_tool(arguments, **options)
        with patch.object(recovery, 'run_tool', side_effect=observe): result = recovery.recover(self.plan)
        self.assertTrue(result['passed'])
        command = next(args for args in calls if args[1] == 'cms')
        self.assertIn('-passin', command)
        self.assertNotIn(passphrase, repr(calls))
        self.assertEqual(Path(self.plan['output']).read_bytes(), self.original.read_bytes())

    def test_other_cipher_modes_and_trailing_cms_data_are_not_own_format(self):
        for algorithm in ['-aes-256-cbc', '-aes-128-gcm']:
            with self.subTest(algorithm=algorithm):
                self.encrypt(algorithm)
                with self.assertRaisesRegex(OpsError, 'own_authenticated_cms_format_required'): recovery.recover(self.plan)
                self.assert_no_output()
        self.encrypt()
        with self.cipher.open('ab') as stream: stream.write(b'extra authenticated-looking OIDs')
        self.make_receipt()
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assert_no_output()

    def test_trusted_receipt_hash_role_source_environment_and_success_are_required(self):
        self.plan['receipt_sha256'] = '0' * 64
        with self.assertRaisesRegex(OpsError, 'trusted_receipt_digest_mismatch'): recovery.recover(self.plan)
        self.assert_no_output(); self.save_receipt()
        for key, value in [('contract', 'dokploy.legacy.v1'), ('task', 'backup-iam'), ('source', 'f' * 40),
                           ('environment', 'foreign'), ('remoteVerified', False), ('privateAclVerified', 1), ('status', 'fail')]:
            with self.subTest(key=key):
                original = self.receipt[key]; self.receipt[key] = value; self.save_receipt()
                with self.assertRaises(OpsError): recovery.recover(self.plan)
                self.assert_no_output(); self.receipt[key] = original; self.save_receipt()

    def test_duplicate_json_and_impossible_receipt_time_refuse(self):
        with self.assertRaises(OpsError): recovery.parse(b'{"task":1,"task":2}')
        self.receipt['startedAt'] = '2026-02-30T12:00:00Z'; self.save_receipt()
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assert_no_output()

    def test_configuration_paths_symlinks_directories_modes_and_duplicate_names_refuse(self):
        for bad in ['../escape', '/absolute', 'symlink', 'directory', 'contiguous', 'mode', 'duplicate', 'pax']:
            with self.subTest(bad=bad):
                with tarfile.open(self.original, 'w') as archive:
                    info = tarfile.TarInfo('../escape' if bad == '../escape' else '/absolute' if bad == '/absolute' else 'deployment')
                    info.mode = 0o644 if bad == 'mode' else 0o600
                    info.size = 1
                    if bad == 'symlink': info.type = tarfile.SYMTYPE; info.linkname = 'secret'; info.size = 0
                    if bad == 'directory': info.type = tarfile.DIRTYPE; info.size = 0
                    if bad == 'contiguous': info.type = tarfile.CONTTYPE
                    if bad == 'pax': info.pax_headers = {'comment': 'not-source-format'}
                    archive.addfile(info, io.BytesIO(b'x') if info.size else None)
                    if bad == 'duplicate': archive.addfile(info, io.BytesIO(b'y'))
                self.encrypt()
                with self.assertRaises(OpsError): recovery.recover(self.plan)
                self.assert_no_output()

    def test_authenticated_but_truncated_or_appended_tar_is_not_published(self):
        original = self.original.read_bytes()
        for altered in [original[:1024], original[:-1], original[:-512] + b'x' * 512]:
            with self.subTest(size=len(altered)):
                self.original.write_bytes(altered); self.encrypt()
                with self.assertRaises((OpsError, tarfile.TarError)): recovery.recover(self.plan)
                self.assert_no_output()

    def test_plaintext_size_cap_and_non_tmpfs_output_refuse(self):
        self.plan['max_plaintext_bytes'] = 1024
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assert_no_output()
        self.plan['max_plaintext_bytes'] = 1024 * 1024
        self.plan['output'] = str(self.case / 'not-ram.tar')
        # This runtime also mounts /tmp as tmpfs; inject the existing custody
        # primitive's refusal rather than treating /tmp as an observed disk.
        with patch.object(recovery, 'tmpfs_required', side_effect=OpsError('protected_tmpfs_required')):
            with self.assertRaisesRegex(OpsError, 'protected_tmpfs_required'): recovery.recover(self.plan)
        self.assert_no_output()

    def test_existing_output_and_symlinks_are_never_overwritten(self):
        output = Path(self.plan['output']); output.write_bytes(b'keep existing')
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assertEqual(output.read_bytes(), b'keep existing')
        output.unlink(); output.symlink_to(self.content)
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assertEqual(self.content.read_bytes(), b'owned binary configuration\x00\xff\n')

    def test_input_symlink_or_unsafe_ancestor_or_private_key_permissions_refuse(self):
        original = self.plan['private_key']
        link = self.case / 'key-link'; link.symlink_to(original); self.plan['private_key'] = str(link)
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assert_no_output(); self.plan['private_key'] = original
        key = self.case / 'unsafe.key'; key.write_bytes(Path(original).read_bytes()); key.chmod(0o644)
        self.plan['private_key'] = str(key)
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.assert_no_output(); self.plan['private_key'] = original
        self.case.chmod(0o777)
        with self.assertRaises(OpsError): recovery.recover(self.plan)
        self.case.chmod(0o700); self.assert_no_output()

    def test_missing_pg_reader_refuses_before_decryption(self):
        self.plan['kind'] = 'iam'
        self.make_receipt()
        with self.assertRaisesRegex(OpsError, 'compatible_postgresql_reader_required'): recovery.recover(self.plan)
        self.assert_no_output()

    def test_known_published_plaintext_survives_honestly_reported_followup_failure(self):
        real_fsync = os.fsync
        def fail_after_publish(fd):
            if Path(self.plan['output']).exists(): raise OSError('owned simulated directory sync failure')
            return real_fsync(fd)
        with patch.object(recovery.os, 'fsync', side_effect=fail_after_publish):
            with self.assertRaises(recovery.PublishedRecoveryError) as caught: recovery.recover(self.plan)
        self.assertIs(caught.exception.plaintext_published, True)
        self.assertEqual(Path(self.plan['output']).read_bytes(), self.original.read_bytes())
        self.assertEqual(list(self.ram.glob('.cms-recovery-*')), [])

    def test_cli_is_categorical_and_never_contains_private_paths_or_plaintext(self):
        path = self.case / 'plan.json'; path.write_text(json.dumps(self.plan)); path.chmod(0o600)
        output = io.StringIO()
        with contextlib.redirect_stdout(output): self.assertEqual(recovery.main(['--plan', str(path)]), 0)
        report = json.loads(output.getvalue())
        self.assertTrue(report['authenticatedDecryption'])
        self.assertNotIn(str(self.root), output.getvalue())
        self.assertNotIn('owned binary configuration', output.getvalue())


if __name__ == '__main__':
    unittest.main()
