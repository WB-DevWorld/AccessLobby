#!/usr/bin/env python3
"""Source-level guards and real TLS/ciphertext transport, not native DB proof."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('owned_recovery_storage', Path(__file__).with_name('iam-database-recovery-storage.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class RecoveryTests(unittest.TestCase):
    def plan(self):
        return {'contract': 'accesslobby.native-database-recovery-input.v1', 'source': 'a' * 40, 'container': 'b' * 64,
                'tag': 'c0804873-93ce-4642-96bb-8855a31c01a8', 'user': 'alrecovery',
                'sourceDatabases': module.SOURCES.copy(), 'restoreDatabases': module.RESTORES.copy()}

    def test_only_exact_owned_ci_stores_are_accepted_never_a_live_or_existing_target(self):
        self.assertEqual(module.validate_plan(self.plan()), self.plan())
        for key, bad in [('contract', 'live'), ('source', 'branch'), ('tag', 'c0804873;command'), ('container', 'short'),
                         ('user', 'root'), ('sourceDatabases', {'identity': 'live', 'iam': 'live'}),
                         ('restoreDatabases', module.SOURCES.copy()), ('source', 42)]:
            changed = self.plan()
            changed[key] = bad
            with self.assertRaises(module.OpsError):
                module.validate_plan(changed)
        changed = self.plan()
        changed['password'] = 'must-not-be-an-argument'
        with self.assertRaises(module.OpsError):
            module.validate_plan(changed)

    def test_full_inventory_binds_every_table_count_and_schema_columns(self):
        values = {'SELECT tablename': b'client\ncredential\nrealm\n', 'information_schema.columns': b'client:id:text:NO\n',
                  'public."client"': b'2\n', 'public."credential"': b'3\n', 'public."realm"': b'2\n'}

        def sql(database, statement):
            self.assertEqual(database, 'owned')
            return next(value for key, value in values.items() if key in statement)

        first = module.inventory(sql, 'owned')
        self.assertEqual(first['tables'], {'client': 2, 'credential': 3, 'realm': 2})
        values['public."credential"'] = b'4\n'
        self.assertNotEqual(module.inventory(sql, 'owned'), first)
        values['public."credential"'] = b'3\n'
        values['information_schema.columns'] = b'client:id:uuid:NO\n'
        self.assertNotEqual(module.inventory(sql, 'owned'), first)

    def test_upgrade_rollback_requires_a_separate_exact_new_pair_and_versioned_plan(self):
        value = self.plan()
        value.update(contract='accesslobby.native-database-upgrade-recovery-input.v1',
                     rollbackDatabases=module.ROLLBACKS.copy())
        self.assertEqual(module.validate_plan(value), value)
        for changed in [{**self.plan(), 'rollbackDatabases': module.ROLLBACKS.copy()},
                        {**value, 'contract': 'accesslobby.native-database-recovery-input.v1'},
                        {**value, 'rollbackDatabases': module.SOURCES.copy()},
                        {**value, 'rollbackDatabases': module.RESTORES.copy()},
                        {**value, 'rollbackDatabases': {'identity': 'live', 'iam': 'live'}},
                        {key: item for key, item in value.items() if key != 'rollbackDatabases'}]:
            with self.assertRaises(module.OpsError):
                module.validate_plan(changed)

    def test_inventory_refuses_injected_names_and_fabricated_minimal_iam_tables(self):
        with self.assertRaises(module.OpsError):
            module.inventory(lambda *_: b'realm; DROP DATABASE live\n', 'owned')
        with self.assertRaises(module.OpsError):
            module.require_native_iam({'tables': {'realm': 2, 'event_entity': 1}})
        value = {'tables': {'realm': 2, 'user_entity': 2, 'credential': 2, 'client': 2, 'databasechangelog': 1}}
        module.require_native_iam(value)
        value['tables']['credential'] = 0
        with self.assertRaises(module.OpsError):
            module.require_native_iam(value)

    def test_actual_authenticated_tls_download_rejects_corrupted_ciphertext_before_restore(self):
        module.OperationsTests.setUpClass()
        fixture = module.OperationsTests('test_missing_postgresql_clients_fail_explicitly_without_fabricating_dump_success')
        try:
            fixture.setUp()
            plaintext, encrypted = fixture.work / 'plain', fixture.work / 'encrypted'
            plaintext.write_bytes(b'PGDMP-owned-source-level-input' * 100)
            module.backup.encrypt_archive(fixture.config, plaintext, encrypted)
            digest, size = module.hashlib.sha256(encrypted.read_bytes()).hexdigest(), encrypted.stat().st_size
            key = 'qualification/source-only-native-recovery.cms'
            store = module.S3Store(fixture.storage)
            store.put_verified(key, encrypted, digest, size)
            report = {'objectKey': key, 'ciphertextSha256': digest, 'ciphertextBytes': size}
            recovered = fixture.work / 'received.cms'
            module.verified_download(store, report, recovered)
            self.assertEqual(recovered.read_bytes(), encrypted.read_bytes())
            self.assertEqual(recovered.stat().st_mode & 0o777, 0o600)
            fixture.server.corrupt_keys.add(key)
            with self.assertRaisesRegex(module.OpsError, 'recovery_ciphertext_integrity_failed'):
                module.verified_download(store, report, fixture.work / 'refused.cms')
        finally:
            try:
                fixture.tearDown()
            finally:
                module.OperationsTests.tearDownClass()


if __name__ == '__main__':
    unittest.main(defaultTest='RecoveryTests')
