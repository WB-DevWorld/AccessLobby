import copy
import datetime as dt
import inspect
import json
import os
from pathlib import Path
import random
import tempfile
import unittest
from unittest import mock

import storage_report as storage
from ops_core import OpsError, task_lock

NOW = dt.datetime(2026, 12, 24, 12, tzinfo=dt.timezone.utc)
API, WEB = 'ghcr.io/example/accesslobby-api', 'ghcr.io/example/accesslobby-web'


def identity(number):
    return 'sha256:' + f'{number:064x}'


def image(number, repo=API, **changes):
    return {'id': identity(number), 'tags': [], 'digests': [f'{repo}@{identity(1000 + number)}'],
            'created': int(NOW.timestamp()) - 86400 * 30 + number, 'size': 100, 'shared': 60, **changes}


def state(images=(), containers=(), services=(), **changes):
    return {'root': '/', 'digests_prove_registry': True, 'images': list(images), 'containers': list(containers),
            'services': list(services), 'volumes': 0, 'volume_bytes': 0, 'cache_bytes': 0, **changes}


def container(value, **changes):
    return {'image': value['id'], 'reference': value['digests'][0] if value['digests'] else value['id'],
            'state': 'running', 'created': int(NOW.timestamp()) - 7200, **changes}


POLICY = {'contract': storage.POLICY, 'environment': 'staging', 'repositories': [API, WEB], 'keep_releases': 2,
          'minimum_age_hours': 24, 'quiet_minutes': 30, 'state_dir': '/'}
LONG_AGO = NOW - dt.timedelta(days=3)


def reasons(value, since=None):
    since = {item['id']: LONG_AGO for item in value['images']} if since is None else since
    return {int(item['id'][7:], 16): item['reason'] for item in storage.plan(value, POLICY, NOW, since)}


class PlanTest(unittest.TestCase):
    def test_keeps_the_newest_releases_of_each_repository(self):
        self.assertEqual(reasons(state([image(n) for n in range(1, 5)] + [image(n, WEB) for n in (11, 12, 13)])),
                         {1: 'removable', 2: 'removable', 3: 'kept_release', 4: 'kept_release',
                          11: 'removable', 12: 'kept_release', 13: 'kept_release'})

    def test_an_image_in_use_stays_in_any_container_state(self):
        old = image(1)
        for status in ('running', 'exited', 'created', 'paused', 'restarting', 'dead'):
            self.assertEqual(reasons(state([old, image(2), image(3), image(4)], [container(old, state=status)]))[1], 'in_use')

    def test_a_service_without_a_container_still_protects_its_image(self):
        old = image(1, tags=[API + ':old'])
        for reference in (API + ':old', old['digests'][0], API + ':other@' + identity(1001)):
            self.assertEqual(reasons(state([old, image(2), image(3)], services=[reference]))[1], 'in_use')

    def test_other_owners_unnamed_and_local_images_stay(self):
        newer = [image(n) for n in (7, 8, 9)]
        found = reasons(state(newer + [image(1, 'ghcr.io/other/app'), image(2, digests=[]), image(3, digests=[], tags=[API + ':local']),
                                       image(4, tags=['ghcr.io/other/app:x']), image(5, API + '-fork'), image(6, created=0)]))
        self.assertEqual({n: found[n] for n in range(1, 7)}, {1: 'other_owner', 2: 'unknown', 3: 'no_registry_copy',
                                                              4: 'other_owner', 5: 'other_owner', 6: 'unknown'})

    def test_digests_prove_nothing_in_the_containerd_store(self):
        self.assertEqual(set(reasons(state([image(n) for n in range(1, 6)], digests_prove_registry=False)).values()), {'no_registry_copy'})

    def test_two_looks_a_day_apart_are_needed(self):
        images = state([image(n) for n in range(1, 4)])
        self.assertEqual(reasons(images, {})[1], 'waiting')
        self.assertEqual(reasons(images, {identity(1): NOW - dt.timedelta(hours=23)})[1], 'waiting')
        self.assertEqual(reasons(images, {identity(1): NOW - dt.timedelta(hours=24)})[1], 'removable')
        self.assertEqual(reasons(images, {identity(1): NOW + dt.timedelta(days=9)})[1], 'waiting')

    def test_a_return_to_use_restarts_the_wait(self):
        old, others = image(1), [image(2), image(3)]
        first = storage.report(state([old, *others]), POLICY, LONG_AGO)
        used = storage.report(state([old, *others], [container(old)]), POLICY, LONG_AGO + dt.timedelta(hours=1), first)
        again = storage.report(state([old, *others]), POLICY, NOW, used)
        self.assertEqual({item['reason'] for item in again['releases'] if item['id'] == old['id']}, {'waiting'})

    def test_random_hosts_never_plan_a_protected_image(self):
        rng = random.Random(2026)
        for _ in range(3000):
            images = [image(n, rng.choice([API, WEB, 'ghcr.io/other/app']), tags=rng.choice([[], [API + f':{n}'], ['other/app:1']]),
                            created=rng.choice([0, None, int(NOW.timestamp()) + 5, int(NOW.timestamp()) - rng.randrange(10 ** 7)]))
                      for n in range(rng.randrange(1, 12))]
            for item in images:
                if rng.random() < .2:
                    item['digests'] = []
            value = state(images, [container(item) for item in images if rng.random() < .3],
                          [item['digests'][0] for item in images if item['digests'] and rng.random() < .2],
                          digests_prove_registry=rng.random() < .9)
            used = {item['image'] for item in value['containers']}
            planned = storage.plan(value, POLICY, NOW, {item['id']: LONG_AGO for item in images if rng.random() < .8})
            self.assertEqual(len(planned), len(images))
            for item in (entry for entry in planned if entry['reason'] == 'removable'):
                source = next(entry for entry in images if entry['id'] == item['id'])
                self.assertNotIn(item['id'], used)
                self.assertFalse(set(source['digests']) & set(value['services']))
                self.assertLessEqual({storage.repository(name) for name in source['tags'] + source['digests']}, {API, WEB})
                self.assertTrue(source['digests'] and source['created'] and value['digests_prove_registry'])
                newer = [entry for entry in images if entry['created'] and source['created'] < entry['created'] <= NOW.timestamp()]
                self.assertGreaterEqual(len(newer), POLICY['keep_releases'])

    def test_quiet_only_when_no_container_is_new(self):
        self.assertTrue(storage.quiet(state([], [container(image(1))]), POLICY, NOW))
        for created in (int(NOW.timestamp()) - 60, int(NOW.timestamp()) + 60, None):
            self.assertFalse(storage.quiet(state([], [container(image(1), created=created)]), POLICY, NOW))


class ReportTest(unittest.TestCase):
    def test_other_owners_are_counted_but_not_named(self):
        value = storage.report(state([image(1, 'ghcr.io/other/secret-app'), image(2)], volumes=3, volume_bytes=7), POLICY, NOW)
        self.assertNotIn('secret-app', json.dumps(value))
        self.assertEqual(value['images']['other_owner'], {'images': 1, 'unshared_bytes': 40})
        self.assertEqual(value['volumes'], {'count': 3, 'bytes': 7, 'action': 'never'})
        self.assertIn('nothing was changed', storage.summary(value))

    def test_refuses_another_environments_report(self):
        with self.assertRaisesRegex(OpsError, 'invalid_previous_report'):
            storage.report(state(), POLICY, NOW, {'contract': storage.REPORT, 'environment': 'production', 'releases': []})


class FakeEngine(storage.Engine):
    def __init__(self, answers):
        super().__init__()
        self.answers, self.asked = answers, []

    def request(self, method, target):
        self.asked.append((method, target))
        name = next(name for name, path in storage.READS.items() if target == storage.API + path)
        return self.answers.get(name, (500, b''))


def answers(**changes):
    value = {'info': {'DockerRootDir': '/', 'DriverStatus': [['Backing Filesystem', 'extfs']], 'Swarm': {'LocalNodeState': 'inactive'}},
             'images': [{'Id': identity(1), 'RepoTags': None, 'RepoDigests': [API + '@' + identity(2)], 'Created': 5, 'Size': 9, 'SharedSize': 4}],
             'containers': [{'ImageID': identity(1), 'Image': API, 'State': 'running', 'Created': 5, 'Command': 'run --key hunter2'}],
             'volumes': {'Volumes': None}, 'usage': {}, 'services': []}
    value.update(changes)
    return {name: (200, json.dumps(item).encode()) for name, item in value.items()}


class ScanTest(unittest.TestCase):
    def test_only_fixed_reads_and_no_secrets(self):
        swarm = {'DockerRootDir': '/', 'Swarm': {'LocalNodeState': 'active', 'ControlAvailable': True}}
        service = {'Spec': {'TaskTemplate': {'ContainerSpec': {'Image': API, 'Env': ['KEY=hunter2']}}}}
        engine = FakeEngine(answers(info=swarm, services=[service]))
        found = storage.scan(engine)
        self.assertEqual({method for method, _ in engine.asked}, {'GET'})
        self.assertEqual(found['services'], [API])
        self.assertNotIn('hunter2', json.dumps(found))

    def test_the_module_can_only_read(self):
        source = inspect.getsource(storage)
        for word in ("'DELETE'", "'POST'", "'PUT'", 'subprocess', 'rmtree', 'os.remove', 'unlink', 'prune'):
            self.assertNotIn(word, source)

    def test_an_incomplete_view_stops_the_report(self):
        for name in storage.READS:
            if name != 'services':
                broken = answers()
                broken[name] = (500, b'')
                with self.assertRaises(OpsError):
                    storage.scan(FakeEngine(broken))
        with self.assertRaisesRegex(OpsError, 'invalid_engine_response'):
            storage.scan(FakeEngine(answers(containers=[{'Image': API}])))
        for swarm in ({'LocalNodeState': 'active', 'ControlAvailable': False}, {'LocalNodeState': 'locked'}):
            with self.assertRaisesRegex(OpsError, 'service_list_unavailable'):
                storage.scan(FakeEngine(answers(info={'DockerRootDir': '/', 'Swarm': swarm})))


class PolicyTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.path = self.folder / 'policy.json'
        self.policy = {**copy.deepcopy(POLICY), 'state_dir': str(self.folder)}

    def write(self, mode=0o600, **changes):
        self.path.write_text(json.dumps({**self.policy, **changes}))
        self.path.chmod(mode)
        return self.path

    def test_protections_cannot_be_loosened(self):
        storage.load_policy(self.write())
        for changes in ({'keep_releases': 1}, {'keep_releases': True}, {'minimum_age_hours': 1}, {'quiet_minutes': 0}, {'repositories': []},
                        {'repositories': ['*']}, {'repositories': ['ghcr.io/example/']}, {'repositories': [API, API]},
                        {'remove_volumes': True}, {'environment': 'any'}):
            with self.assertRaises(OpsError, msg=str(changes)):
                storage.load_policy(self.write(**changes))

    def test_a_policy_others_can_change_is_refused(self):
        for mode in (0o666, 0o620, 0o644):
            with self.assertRaises(OpsError):
                storage.load_policy(self.write(mode))
        with mock.patch.object(os, 'geteuid', return_value=54321):
            self.write()
            os.chown(self.path, 12345, 12345) if os.getuid() == 0 else self.skipTest('needs root to change the owner')
            with self.assertRaises(OpsError):
                storage.load_policy(self.path)

    def test_a_state_folder_others_can_change_is_refused(self):
        shared = self.folder / 'shared'
        shared.mkdir()
        shared.chmod(0o777)
        with self.assertRaisesRegex(OpsError, 'unsafe_protected_path'):
            storage.load_policy(self.write(state_dir=str(shared)))

    def test_run_keeps_a_history_and_refuses_a_second_copy(self):
        engine = FakeEngine(answers())
        storage.run(self.write(), engine, NOW)
        storage.run(self.path, engine, NOW + dt.timedelta(days=1))
        self.assertEqual(len((self.folder / 'storage-history.jsonl').read_text().splitlines()), 2)
        with task_lock(self.folder, 'storage-report'), self.assertRaisesRegex(OpsError, 'operation_already_running'):
            storage.run(self.path, engine, NOW)


if __name__ == '__main__':
    unittest.main()
