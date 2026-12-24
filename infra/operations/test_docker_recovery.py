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

    def test_only_reads_and_starts(self):
        source = (HERE / 'docker_recovery.py').read_text()
        verbs = {part.split("'")[0] for part in source.split("docker('")[1:]}
        self.assertEqual(verbs, {'ps', 'inspect', 'start'})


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
