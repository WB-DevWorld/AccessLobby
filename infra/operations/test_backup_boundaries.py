"""Recipient custody and destructive-retention regressions; no network/provider."""
import datetime as dt
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import backup
from ops_core import OpsError, run_tool
from s3_store import S3Store


class RecipientCustodyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.openssl = shutil.which('openssl')
        if cls.openssl is None:
            raise unittest.SkipTest('OpenSSL is required for the actual recipient proof')
        cls.directory = tempfile.TemporaryDirectory(prefix='backup-recipient-')
        cls.root = Path(cls.directory.name)
        for name, bits in [('approved', 3072), ('replacement', 1024)]:
            subprocess.run([cls.openssl, 'req', '-x509', '-newkey', 'rsa:' + str(bits), '-nodes', '-days', '30',
                            '-subj', '/CN=' + name, '-keyout', str(cls.root / (name + '.key')),
                            '-out', str(cls.root / (name + '.pem'))], check=True, timeout=30,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def test_rotation_after_validation_cannot_change_recipient_or_bypass_key_strength(self):
        with tempfile.TemporaryDirectory(prefix='case-', dir=self.root) as name:
            work = Path(name)
            approved = (self.root / 'approved.pem').read_bytes()
            selected, source, encrypted, restored = [work / item for item in ['selected.pem', 'source', 'backup.cms', 'restored']]
            selected.write_bytes(approved)
            # Public certificates remain supported without private-file modes.
            selected.chmod(0o644)
            source.write_bytes(b'owned fixture configuration requiring the approved recovery key')
            config = {'tools': {'openssl': self.openssl}, 'encryption_certificate': str(selected)}

            def rotate(arguments, **options):
                result = run_tool(arguments, **options)
                if arguments[1] == 'x509' and '-text' in arguments:
                    selected.write_bytes((self.root / 'replacement.pem').read_bytes())
                return result

            with patch('backup.run_tool', side_effect=rotate):
                receipt = backup.encrypt_archive(config, source, encrypted)
            self.assertNotEqual(selected.read_bytes(), approved, 'The actual configured file rotated during the operation')
            self.assertEqual(receipt, hashlib.sha256(approved).hexdigest())
            run_tool([self.openssl, 'cms', '-decrypt', '-binary', '-inform', 'DER', '-in', str(encrypted),
                      '-recip', str(self.root / 'approved.pem'), '-inkey', str(self.root / 'approved.key'),
                      '-out', str(restored)], timeout=15)
            self.assertEqual(restored.read_bytes(), source.read_bytes(), 'The receipt must identify the actual encryption recipient')


class RetentionMetadataTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='backup-retention-')
        self.addCleanup(self.directory.cleanup)
        credentials = Path(self.directory.name) / 'credentials.json'
        credentials.write_text(json.dumps({'access_key': 'owned-fixture', 'secret_key': 'owned-fixture'}))
        credentials.chmod(0o600)
        self.store = S3Store({'endpoint': 'https://s3.example.invalid', 'bucket': 'owned-backups', 'region': 'owned',
                              'prefix': 'approved', 'credentials_file': str(credentials), 'retention_days': 30, 'minimum_copies': 2})
        self.prefix = 'approved/isolated/identity/'
        self.content = b'owned fixture ciphertext'
        self.digest = hashlib.sha256(self.content).hexdigest()
        self.keys = [self.prefix + date + '-' + str(index) * 32 + '-' + self.digest + '.cms'
                     for index, date in enumerate(['20260101T000000Z', '20261128T000000Z', '20261129T000000Z'])]
        self.deleted = []
        self.grantee = '<Grantee><ID>owner</ID></Grantee>'
        self.listing_control = '<Prefix>' + self.prefix + '</Prefix><IsTruncated>false</IsTruncated>'
        self.listing_rows = ''.join('<Contents><Key>' + key + '</Key></Contents>' for key in self.keys)
        self.store._request = self.request

    def request(self, method, key='', *, query=None, **_options):
        if method == 'DELETE':
            self.deleted.append(key)
            return b'', self.digest, 0
        self.assertEqual(method, 'GET')
        if query and 'list-type' in query:
            body = ('<ListBucketResult>' + self.listing_control + self.listing_rows + '</ListBucketResult>').encode()
        elif query and 'acl' in query:
            body = ('<AccessControlPolicy><Owner><ID>owner</ID></Owner><AccessControlList><Grant>' +
                    self.grantee + '<Permission>FULL_CONTROL</Permission></Grant></AccessControlList></AccessControlPolicy>').encode()
        else:
            body = self.content
        return body, hashlib.sha256(body).hexdigest(), len(body)

    def prune(self):
        return self.store.prune(self.prefix, dt.datetime(2026, 12, 1, tzinfo=dt.timezone.utc))

    def test_second_foreign_grantee_cannot_authorize_deleting_the_old_recovery_copy(self):
        self.grantee += '<Grantee><ID>foreign-account</ID></Grantee>'
        with self.assertRaises(OpsError):
            self.prune()
        self.assertEqual(self.deleted, [], 'An uncertain retained-copy ACL must preserve every older backup')

    def test_duplicate_grantee_identity_cannot_be_reported_as_a_private_retention_floor(self):
        self.grantee = '<Grantee><ID>owner</ID><ID>foreign-account</ID></Grantee>'
        with self.assertRaises(OpsError):
            self.prune()
        self.assertEqual(self.deleted, [])

    def test_conflicting_listing_controls_cannot_authorize_deletion(self):
        for control in [self.listing_control + '<Prefix>foreign/</Prefix>',
                        self.listing_control + '<IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken>']:
            with self.subTest(control=control):
                self.listing_control = control
                with self.assertRaises(OpsError):
                    self.prune()
                self.assertEqual(self.deleted, [])

    def test_unambiguous_owner_acl_and_complete_listing_allow_the_scoped_expired_delete(self):
        self.assertEqual(self.prune(), 1)
        self.assertEqual(self.deleted, [self.keys[0]])


if __name__ == '__main__':
    unittest.main()
