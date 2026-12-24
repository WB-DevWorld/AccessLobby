"""Rules of the Docker recovery helper and the command guard. No Docker needed."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent / 'docker-recovery'
spec = importlib.util.spec_from_file_location('docker_recovery', HERE / 'docker_recovery.py')
recovery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recovery)


def container(name, *, image='app:1', status='exited', policy='unless-stopped', labels=None, started='2'):
    return {'Id': name, 'Name': f'/{name}', 'Config': {'Image': image, 'Labels': labels},
            'HostConfig': {'RestartPolicy': {'Name': policy}},
            'State': {'Status': status, 'Running': status == 'running', 'StartedAt': started}}


class RecoveryTests(unittest.TestCase):
    def run_main(self, containers, engine, state):
        started = []

        def docker(*args, **_):
            if args[0] == 'start':
                started.append(args[1])
                next(c for c in containers if c['Id'] == args[1])['State'].update(Status='running', Running=True)
            return '[]'
        with mock.patch.object(recovery, 'docker', docker), \
                mock.patch.object(recovery, 'inspect_all', lambda: containers), \
                mock.patch.object(recovery, 'engine_identity', lambda _: engine):
            code = recovery.main(['--state', str(state)])
        return code, started

    def test_starts_only_what_ran_before_databases_first(self):
        items = [container('web', status='running', started='1'),
                 container('db', image='postgres:17', status='running'),
                 container('stopped-by-hand'),
                 container('job', status='running', policy='no'),
                 container('swarm', status='running', labels={'com.docker.swarm.service.id': 'x'})]
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / 'state.json'
            self.assertEqual(self.run_main(items, 'one', state), (0, []))
            self.assertEqual(json.loads(state.read_text())['running'], ['db', 'web'])
            for item in items:
                item['State'].update(Status='exited', Running=False)
            self.assertEqual(self.run_main(items, 'two', state), (0, ['db', 'web']))
            self.assertEqual(self.run_main(items, 'two', state), (0, []))

    def test_same_engine_never_starts_a_container_someone_stopped(self):
        item = container('web', status='running')
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / 'state.json'
            self.run_main([item], 'one', state)
            item['State'].update(Status='exited', Running=False)
            self.assertEqual(self.run_main([item], 'one', state), (0, []))
            self.assertEqual(self.run_main([item], 'two', state), (0, []))

    def test_first_run_starts_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(self.run_main([container('web')], 'one', Path(folder) / 's.json'), (0, []))

    def test_docker_away_and_broken_list_are_no_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / 'state.json'
            state.write_text('{"engine": "one", "running": ["web"]}')
            self.assertEqual(recovery.main(['--state', str(state), '--pid-file', f'{folder}/none']), 0)
            self.assertIn('web', state.read_text())
            for broken in ('', '{"engine"', '[]', '{"engine": "one"}'):
                state.write_text(broken)
                self.assertEqual(self.run_main([container('web', status='running')], 'one', state), (0, []))
                self.assertEqual(json.loads(state.read_text())['running'], ['web'])

    def crash_with_failing_start(self, failures, runs):
        item, tries = container('web', status='running'), []

        def docker(*args, **_):
            if args[0] == 'start':
                tries.append(args[1])
                if len(tries) <= failures:
                    raise RuntimeError('port is taken')
                item['State'].update(Status='running', Running=True)
            return '[]'
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / 'state.json'
            self.run_main([item], 'one', state)
            item['State'].update(Status='exited', Running=False)
            with mock.patch.object(recovery, 'docker', docker), \
                    mock.patch.object(recovery, 'inspect_all', lambda: [item]), \
                    mock.patch.object(recovery, 'engine_identity', lambda _: 'two'):
                codes = [recovery.main(['--state', str(state)]) for _ in range(runs)]
            return codes, len(tries), json.loads(state.read_text())

    def test_failed_start_is_tried_again_until_it_works(self):
        codes, tries, saved = self.crash_with_failing_start(failures=1, runs=3)
        self.assertEqual((codes, tries), ([1, 0, 0], 2))
        self.assertEqual((saved['running'], saved['retry']), (['web'], []))

    def test_failed_start_is_given_up_after_five_tries(self):
        codes, tries, saved = self.crash_with_failing_start(failures=99, runs=8)
        self.assertEqual((codes, tries, saved['retry']), ([1, 1, 1, 1, 1, 0, 0, 0], 5, []))

    def test_second_crash_keeps_what_still_waits_for_a_try(self):
        items = [container('db', image='postgres:17'), container('web', status='running')]
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / 'state.json'
            state.write_text(json.dumps({'engine': 'two', 'running': ['web'], 'retry': ['db'], 'tries': 1}))
            items[1]['State'].update(Status='exited', Running=False)
            self.assertEqual(self.run_main(items, 'three', state), (0, ['db', 'web']))
            self.assertEqual(json.loads(state.read_text())['running'], ['db', 'web'])

    def test_database_known_by_its_service_name(self):
        item = container('x', image='sha256:abc', labels={'com.docker.compose.service': 'identity-db'})
        self.assertTrue(recovery.is_database(item))
        self.assertFalse(recovery.is_database(container('web')))

    def test_only_reads_and_starts(self):
        source = (HERE / 'docker_recovery.py').read_text()
        verbs = {part.split("'")[0] for part in source.split("docker('")[1:]}
        self.assertEqual(verbs, {'ps', 'inspect', 'start'})


class UnitFileTests(unittest.TestCase):
    def test_service_and_timer_say_what_to_run_and_when(self):
        service = (HERE / 'docker-recovery.service').read_text()
        self.assertIn('ExecStart=/usr/bin/python3 /usr/local/lib/docker-recovery/docker_recovery.py\n', service)
        self.assertNotIn('Condition', service)
        self.assertIn('OnCalendar=minutely\n', (HERE / 'docker-recovery.timer').read_text())


class GuardTests(unittest.TestCase):
    def run_guard(self, *args):
        with tempfile.TemporaryDirectory() as folder:
            real = Path(folder) / 'docker'
            real.write_text('#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n')
            real.chmod(0o755)
            return subprocess.run([str(HERE / 'docker-guard'), *args], capture_output=True, text=True,
                                  env={**os.environ, 'DOCKER_GUARD_REAL': str(real)})

    def test_refuses_the_agreed_commands(self):
        for line in ('buildx history ls', '--context default buildx history inspect', 'builder history ls',
                     'buildx --builder default history ls', '-H x volume prune', 'volume prune -f',
                     'system prune -a --volumes'):
            with self.subTest(line):
                result = self.run_guard(*line.split())
                self.assertEqual((result.returncode, result.stdout), (64, ''))

    def test_passes_everything_else_unchanged(self):
        for args in (('ps', '-a'), ('volume', 'ls'), ('buildx', 'build', '.'), ('system', 'df'),
                     ('exec', 'x', 'echo', 'buildx history ls', 'a  b'), ('run', 'app', 'volume', 'prune'), ()):
            with self.subTest(args):
                result = self.run_guard(*args)
                self.assertEqual((result.returncode, result.stdout), (0, ''.join(f'[{a}]' for a in args)))


if __name__ == '__main__':
    unittest.main()
