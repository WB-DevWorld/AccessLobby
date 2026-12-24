#!/usr/bin/env python3
"""Rehearse a storage cleanup on a private, throwaway Docker engine. Needs root and Docker.

The Cleaner below is a prototype and lives only here. Nothing installs it, and it
refuses every engine except the one this script starts in a temporary folder.
See docs/runbooks/storage-lifecycle.md.

    python3 infra/scripts/storage_rehearsal.py [--output report.json]
"""
import argparse
import contextlib
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'operations'))
import storage_report as storage  # noqa: E402
from ops_core import OpsError, atomic_json, read_json, task_lock, timestamp, utc_now  # noqa: E402

BUSYBOX = 'busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028'
REGISTRY = 'registry@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373'
MARKER = 'accesslobby-storage-rehearsal'
WRITE_API = '/v1.48'
DAY = dt.timedelta(hours=25)


class Cleaner:
    """Remove planned releases one at a time, asking everything again before each."""

    def __init__(self, engine, policy_path, *, clock=utc_now, before_check=None, before_delete=None):
        self.engine, self.policy_path, self.clock = engine, policy_path, clock
        self.before_check, self.before_delete = before_check or (lambda _: None), before_delete or (lambda _: None)
        self.stop = threading.Event()

    def audit(self, **entry):
        fd = os.open(self.log, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w') as stream:
            stream.write(json.dumps({'time': timestamp(), **entry}, sort_keys=True) + '\n')
            stream.flush()
            os.fsync(fd)

    def registry_has(self, image):
        # Reads the registry through the engine: a copy must exist now, not only once.
        return bool(image['digests']) and all(
            self.engine.request('GET', f"{WRITE_API}/distribution/{quote(item, safe='/:@')}/json")[0] == 200 for item in image['digests'])

    def decide(self, policy, previous, wanted):
        """The current decision for one image, or why nothing may be removed now."""
        now, state = self.clock(), storage.scan(self.engine)
        if not storage.quiet(state, policy, now):
            return 'not_quiet', None
        fresh = storage.report(state, policy, now, previous)
        reason = next((item['reason'] for item in fresh['releases'] if item['id'] == wanted), 'gone')
        image = next((item for item in state['images'] if item['id'] == wanted), None)
        if reason == 'removable' and not self.registry_has(image):
            return 'no_registry_copy', image
        return reason, image

    def remove(self, image):
        """Never forced: the engine itself refuses while any container uses the image."""
        for name in image['tags'] + image['digests']:
            status, _ = self.engine.request('DELETE', f"{WRITE_API}/images/{quote(name, safe='/:@')}?force=false")
            if status not in (200, 404):
                return 'kept_by_engine'
        return 'removed'

    def run(self):
        policy = storage.load_policy(self.policy_path)
        folder = Path(policy['state_dir'])
        if policy['environment'] != 'rehearsal' or not (folder / MARKER).exists():
            raise OpsError('rehearsal_only')
        self.log, results = folder / 'storage-audit.jsonl', {}
        with task_lock(folder, 'storage-clean'):
            previous = read_json(folder / 'storage-latest.json', 4 * 1024 * 1024)
            start = storage.report(storage.scan(self.engine), policy, self.clock(), previous)
            for item in (entry for entry in start['releases'] if entry['reason'] == 'removable'):
                if self.stop.is_set():
                    self.audit(event='interrupted')
                    break
                self.before_check(item['id'])
                reason, image = self.decide(policy, previous, item['id'])
                if reason == 'removable':
                    self.audit(event='intent', image=item['id'], names=image['tags'] + image['digests'])
                    self.before_delete(item['id'])
                    reason = self.remove(image)
                results[item['id']] = reason
                self.audit(event='result', image=item['id'], result=reason)
        return results


class Host:
    """A private engine, a private registry and the fixtures on them."""

    def __init__(self, folder):
        self.folder, self.socket = Path(folder), Path(folder) / 'docker.sock'
        self.state, self.policy = self.folder / 'state', self.folder / 'policy.json'
        self.state.mkdir(mode=0o700)
        (self.state / MARKER).touch(mode=0o600)
        self.process, self.engine = None, storage.Engine(self.socket)
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            self.registry = f'127.0.0.1:{probe.getsockname()[1]}'
        self.api = self.registry + '/example/accesslobby-api'

    def docker(self, *arguments, check=True, text=None):
        done = subprocess.run(['docker', '--host', f'unix://{self.socket}', *arguments], capture_output=True, text=True,
                              input=text, timeout=300)
        if check and done.returncode:
            raise RuntimeError(f"docker {' '.join(arguments[:3])}: {done.stderr[-600:]}")
        return done.stdout.strip() if check else done

    def start(self):
        for name in (BUSYBOX, REGISTRY):
            if subprocess.run(['docker', 'image', 'inspect', name], capture_output=True).returncode:
                subprocess.run(['docker', 'pull', '-q', name], check=True, capture_output=True)
        subprocess.run(['docker', 'tag', BUSYBOX, 'rehearsal-base:1'], check=True)
        subprocess.run(['docker', 'tag', REGISTRY, 'rehearsal-registry:1'], check=True)
        archive = self.folder / 'base.tar'
        subprocess.run(['docker', 'save', '-o', archive, 'rehearsal-base:1', 'rehearsal-registry:1'], check=True)
        with open(self.folder / 'engine.log', 'wb') as log:
            self.process = subprocess.Popen(
                ['dockerd', '--host', f'unix://{self.socket}', '--data-root', self.folder / 'data', '--exec-root', self.folder / 'exec',
                 '--pidfile', self.folder / 'engine.pid', '--bridge=none', '--iptables=false', '--ip6tables=false',
                 # The same image store as the servers.
                 '--feature', 'containerd-snapshotter=false'], stdout=log, stderr=log, start_new_session=True)
        for _ in range(120):
            if self.docker('info', check=False).returncode == 0:
                break
            time.sleep(.5)
        else:
            raise RuntimeError((self.folder / 'engine.log').read_text()[-1500:])
        self.docker('load', '-i', str(archive))
        archive.unlink()
        self.docker('run', '-d', '--name', 'registry', '--network', 'host', '-e', f'REGISTRY_HTTP_ADDR={self.registry}',
                    '-e', 'OTEL_TRACES_EXPORTER=none', 'rehearsal-registry:1')
        self.docker('swarm', 'init', '--advertise-addr', '127.0.0.1', '--listen-addr', '127.0.0.1:0')

    def stop(self):
        if self.process:
            with contextlib.suppress(Exception):
                self.docker('ps', '-aq') and self.docker('rm', '-f', *self.docker('ps', '-aq').split())
            self.process.terminate()
            with contextlib.suppress(subprocess.TimeoutExpired):
                self.process.wait(60)
        for line in reversed(Path('/proc/mounts').read_text().splitlines()):
            if line.split()[1].startswith(str(self.folder) + '/'):
                subprocess.run(['umount', line.split()[1]], check=False)

    def build(self, tag, dockerfile, *options):
        return self.docker('build', '--network=none', '-q', '-t', tag, *options, '-', text=dockerfile)

    def release(self, name, number, push=True, repository=None):
        tag = f'{repository or self.api}:{name}{number}'
        self.build(tag, f'FROM rehearsal-base:1\nRUN head -c 3000000 /dev/urandom > /release && echo {name}{number} > /name\n'
                        'CMD ["sleep", "100000"]\n')
        if push:
            self.docker('push', '-q', tag)
        identity = self.docker('image', 'inspect', '-f', '{{.Id}}', tag)
        time.sleep(1.1)  # Creation times have whole seconds.
        return tag, identity

    def write_policy(self, **changes):
        self.policy.write_text(json.dumps({
            'contract': storage.POLICY, 'environment': 'rehearsal', 'repositories': [self.api], 'keep_releases': 2,
            'minimum_age_hours': 24, 'quiet_minutes': 10, 'state_dir': str(self.state), **changes}))
        self.policy.chmod(0o600)

    def ids(self):
        return {item['Id'] for item in self.engine.read('images')}

    def disk(self):
        return int(subprocess.run(['du', '-sB1', self.folder / 'data'], capture_output=True, text=True, check=True).stdout.split()[0])


def later():
    return utc_now() + DAY


def need(condition, message):
    if not condition:
        raise AssertionError(message)


def volume_digest(host, volume):
    return host.docker('run', '--rm', '--network=none', '-v', f'{volume}:/data:ro', 'rehearsal-base:1', 'sh', '-c',
                       'find /data -type f | sort | xargs sha256sum | sha256sum')


def refuses(code, function):
    try:
        function()
    except OpsError as error:
        need(error.code == code, f'expected {code}, got {error.code}')
        return
    raise AssertionError(f'expected {code}')


def releases_and_races(host, results):
    host.write_policy()
    tags = dict(host.release('r', number) for number in range(1, 10))
    host.engine.request('POST', f'{WRITE_API}/build/prune?all=true')  # As on a server that only downloads images.
    names = {tag.rsplit(':', 1)[1]: identity for tag, identity in tags.items()}
    name = lambda number: f'{host.api}:r{number}'
    other, other_id = host.release('x', 1, repository=host.registry + '/other-team/app')
    local, local_id = host.release('local', 1, push=False)
    host.docker('tag', name(2), host.registry + '/other-team/shared:1')  # Also another owner's.

    host.docker('volume', 'create', 'user-uploads')
    host.docker('volume', 'create', 'live-data')
    host.docker('run', '--rm', '--network=none', '-v', 'user-uploads:/data', 'rehearsal-base:1', 'sh', '-c',
                'head -c 2000000 /dev/urandom > /data/photo; echo notes > /data/notes')
    # A running app that writes to its data ten times a second.
    host.docker('run', '-d', '--name', 'live', '--network=none', '--restart=unless-stopped', '-e', 'SECRET=hunter2-rehearsal', '-v',
                'live-data:/data', name(9), 'sh', '-c', 'i=0; while :; do i=$((i+1)); echo $i $(cut -d" " -f1 /proc/uptime) >> /data/beats; sleep .1; done')
    host.docker('create', '--name', 'stopped', '--network=none', name(1))
    host.docker('service', 'create', '-d', '--name', 'scaled-to-zero', '--replicas', '0', '--no-resolve-image', name(3))
    uploads = volume_digest(host, 'user-uploads')
    live = lambda: host.docker('inspect', '-f', '{{.Id}} {{.State.StartedAt}} {{.RestartCount}} {{.State.Running}}', 'live')
    before_live = live()

    first = storage.run(host.policy, host.engine)
    need(not first['quiet'], 'new containers must count as a deployment')
    need({item['reason'] for item in first['releases']} <= {'in_use', 'kept_release', 'waiting', 'no_registry_copy'}, 'one look must not be enough')
    need(Cleaner(host.engine, host.policy).run() == {}, 'nothing may be removed on the first day')

    # Expected: r9 runs, r1 is stopped, r3 is a stopped service, r2 is shared, r8 and r7 are kept.
    dry = storage.report(storage.scan(host.engine), storage.load_policy(host.policy), later(), first)
    planned = {item['id'] for item in dry['releases'] if item['reason'] == 'removable'}
    need(planned == {names[f'r{number}'] for number in (4, 5, 6)}, 'the plan must hold exactly r4, r5 and r6')
    need(host.ids() >= set(names.values()), 'a dry run must remove nothing')

    # 6. Ownership and permissions.
    for broken, change in (('invalid_configuration', {'keep_releases': 0}), ('invalid_configuration', {'remove_volumes': True})):
        host.write_policy(**change)
        refuses(broken, Cleaner(host.engine, host.policy).run)
    host.write_policy()
    host.policy.chmod(0o666)
    refuses('unsafe_protected_path', Cleaner(host.engine, host.policy).run)
    host.write_policy(environment='staging')
    refuses('rehearsal_only', Cleaner(host.engine, host.policy).run)
    host.write_policy()
    child = os.fork()
    if child == 0:
        os.setgid(65534)
        os.setuid(65534)
        try:
            storage.scan(host.engine)
        except OpsError:
            os._exit(0)
        os._exit(1)
    need(os.waitpid(child, 0)[1] == 0, 'an ordinary user must not reach the engine')
    results['6_ownership'] = 'another team\'s, a shared and a local image kept; loose, foreign and unknown policies refused; ordinary user refused'

    # 7. Races. A deployment that starts now stops the cleanup; each later check has its own trap.
    need(set(Cleaner(host.engine, host.policy).run().values()) <= {'not_quiet'}, 'a fresh deployment must stop the cleanup')
    r4 = names['r4']
    def takes(kind):
        def hook(identity):
            if identity == r4:
                host.docker('create', '--name', kind, '--network=none', name(4))
        return hook
    policy, previous = storage.load_policy(host.policy), first
    host.docker('create', '--name', 'late', '--network=none', name(4))
    need(Cleaner(host.engine, host.policy, clock=later).decide(policy, previous, r4)[0] == 'in_use', 'the second check must see the new container')
    host.docker('rm', 'late')
    cleaner = Cleaner(host.engine, host.policy, clock=later)
    _, image = cleaner.decide(policy, previous, r4)
    takes('last-moment')(r4)
    need(cleaner.remove(image) == 'kept_by_engine', 'the engine must refuse at the last moment')
    need(r4 in host.ids() and host.docker('start', 'last-moment') == 'last-moment', 'the late container must start')
    host.docker('rm', '-f', 'last-moment')

    with task_lock(host.state, 'storage-clean'):
        refuses('operation_already_running', Cleaner(host.engine, host.policy, clock=later).run)

    # The registry is down: nothing that cannot be downloaded again may go.
    host.docker('pause', 'registry')
    slow = storage.Engine(host.socket, timeout=4)
    try:
        need(not Cleaner(slow, host.policy).registry_has(image), 'no registry, no removal')
    except OpsError as error:
        need(error.code == 'engine_unavailable', error.code)
    host.docker('unpause', 'registry')

    # 8. Killed between the intent and the removal, then stopped politely after one image.
    child = os.fork()
    if child == 0:
        Cleaner(host.engine, host.policy, clock=later, before_delete=lambda _: os.kill(os.getpid(), signal.SIGKILL)).run()
        os._exit(1)
    need(os.WIFSIGNALED(os.waitpid(child, 0)[1]), 'the cleanup must have been killed')
    log = lambda: [json.loads(line) for line in (host.state / 'storage-audit.jsonl').read_text().splitlines()]
    need(log()[-1]['event'] == 'intent' and planned <= host.ids(), 'a killed run must leave its intent and every image')
    polite = Cleaner(host.engine, host.policy, clock=later)
    polite.before_delete = lambda _: polite.stop.set()
    before = host.disk()
    done = polite.run()
    freed = before - host.disk()
    need(len(done) == 1 and log()[-1]['event'] == 'interrupted', 'a stopped run must end after the image in hand')
    need(2_500_000 < freed < 6_000_000, f'one 3 MB release must free its own space: {freed}')

    # 3 and 7. Finish while a build uses a planned image and other deployments come and go.
    left = [number for number in (4, 5, 6) if names[f'r{number}'] not in done]
    base = name(left[0])
    building = subprocess.Popen(['docker', '--host', f'unix://{host.socket}', 'build', '--network=none', '-q', '-t', 'active-build', '-'],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    building.stdin.write(f'FROM {base}\nRUN sleep 6 && cat /name > /built\n')
    building.stdin.close()
    building.stdin = None
    time.sleep(2)
    broken, attempts, over = [], [0], threading.Event()
    def deployments():
        while not over.is_set():
            started = host.docker('run', '--rm', '--network=none', name(left[-1]), 'cat', '/name', check=False)
            attempts[0] += 1
            if started.returncode or started.stdout.strip() != f'r{left[-1]}':
                broken.append(started.stderr[-300:])
    workers = [threading.Thread(target=deployments) for _ in range(2)]
    for worker in workers:
        worker.start()
    try:
        while attempts[0] < 30:
            done.update(Cleaner(host.engine, host.policy, clock=later).run())
    finally:
        over.set()
        for worker in workers:
            worker.join()
    need(not broken, f'{len(broken)} of {attempts[0]} deployments failed: {broken[:1]}')
    need(building.wait(120) == 0, 'the active build must succeed: ' + building.stderr.read()[-400:])
    done.update(Cleaner(host.engine, host.policy, clock=later).run())
    need(set(done) == planned and set(done.values()) == {'removed'}, f'all planned images must be gone: {done}')
    results['3_builds'] = 'a build on a planned image finished while the image was removed'
    results['7_races'] = (f'new container before the check, and between check and removal: kept; second cleanup refused; '
                          f'{attempts[0]} deployments during cleanup, 0 failed')
    results['8_audit'] = 'killed and stopped runs left no damage; the next run finished; every removal has an intent and a result'
    removed = {entry['image'] for entry in log() if entry.get('result') == 'removed'}
    need(removed == planned == {entry['image'] for entry in log() if entry['event'] == 'intent'} & planned, 'the audit must match')
    for path in host.state.glob('storage-*'):
        need(path.stat().st_mode & 0o077 == 0 and 'hunter2' not in path.read_text(), f'{path.name} must be private and free of secrets')

    # 1, 2 and 5. The rest of the host is as it was.
    kept = {names[f'r{number}'] for number in (1, 2, 3, 7, 8, 9)} | {other_id, local_id}
    need(kept <= host.ids(), 'every protected image must remain')
    need(live() == before_live, 'the running app must not restart')
    uptime = float(host.docker('exec', 'live', 'cut', '-d ', '-f1', '/proc/uptime'))
    beats = [line.split() for line in host.docker('exec', 'live', 'cat', '/data/beats').splitlines()]
    gaps = [float(b[1]) - float(a[1]) for a, b in zip(beats, beats[1:])]
    need([int(beat[0]) for beat in beats] == list(range(1, len(beats) + 1)), 'the live data must have no gap')
    need(max(gaps) < 2 and float(beats[-1][1]) > uptime - 2, 'the live app must have kept writing until now')
    need(volume_digest(host, 'user-uploads') == uploads, 'unused user data must be identical')
    host.docker('start', 'stopped')
    host.docker('service', 'scale', '-d', 'scaled-to-zero=1')
    results['1_running'] = f'same container, no restart; {len(beats)} writes, longest pause {max(gaps):.2f} s'
    results['2_active_data'] = f'{len(beats)} of {len(beats)} records in order'
    results['5_user_data'] = 'a volume no container uses is identical; the cleanup has no volume action'

    # The way back: a removed release downloads and starts again.
    host.docker('pull', '-q', name(4))
    need(host.docker('run', '--rm', '--network=none', name(4), 'cat', '/name') == 'r4', 'a removed release must come back')
    results['return_to_removed_release'] = 'downloaded and started'
    results['disk_freed_by_one_release'] = freed


def shared_cache(host, results):
    """4. A size limit keeps the dependency layer; the nightly wipe does not. The dependency step is simulated."""
    app = lambda change: (f'FROM rehearsal-base:1\nRUN sleep 8 && head -c 60000000 /dev/urandom > /dependencies\n'
                          f'RUN echo {change} > /source\n')
    def timed(change):
        started = time.monotonic()
        host.build('cache-app', app(change))
        return round(time.monotonic() - started, 1)
    size = lambda: storage.scan(host.engine)['cache_bytes']
    cold = timed('one')
    for number in range(4):
        host.build('stale-app', f'FROM rehearsal-base:1\nRUN head -c 50000000 /dev/urandom > /old{number}\n')
    warm = timed('two')
    def drop_images():  # What only an image holds is not counted as cache.
        host.docker('rmi', '-f', 'cache-app')
        host.docker('image', 'prune', '-f')
    host.docker('rmi', '-f', 'stale-app')
    drop_images()
    full = size()
    status, _ = host.engine.request('POST', f'{WRITE_API}/build/prune?all=true&max-used-space=120000000')
    need(status == 200, 'the cache limit must be accepted')
    limited, limited_build = size(), timed('three')
    need(limited <= 120000000 < full, f'the limit must hold: {full} to {limited}')
    need(limited_build < cold / 2, f'the dependency layer must survive: {limited_build} s against {cold} s')
    drop_images()
    host.engine.request('POST', f'{WRITE_API}/build/prune?all=true')
    wiped, wiped_build = size(), timed('four')
    need(wiped_build > cold / 2, 'the comparison needs a cold build after the wipe')
    results['4_cache'] = {'before': {'cache_bytes': full, 'build_seconds': warm}, 'with_limit': {'cache_bytes': limited, 'build_seconds': limited_build},
                          'after_nightly_wipe': {'cache_bytes': wiped, 'build_seconds': wiped_build}, 'cold_build_seconds': cold}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--output')
    options = parser.parse_args()
    if os.geteuid():
        parser.error('needs root, to start a private Docker engine')
    folder, results = tempfile.mkdtemp(prefix='storage-rehearsal-', dir='/var/tmp'), {}
    host, started = Host(folder), time.monotonic()
    try:
        host.start()
        releases_and_races(host, results)
        shared_cache(host, results)
        results['passed'] = True
    finally:
        host.stop()
        shutil.rmtree(folder)
    results['seconds'] = round(time.monotonic() - started)
    text = json.dumps(results, indent=2, sort_keys=True)
    if options.output:
        Path(options.output).write_text(text + '\n')
    print(text)


if __name__ == '__main__':
    main()
