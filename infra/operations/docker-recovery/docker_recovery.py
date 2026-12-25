#!/usr/bin/env python3
"""Start again what was running before Docker restarted.

After a crash, Docker marks containers as stopped and does not bring back those with
the restart policy `unless-stopped`. Each run of this program, once a minute:

- same Docker process as last time: save the list of running containers;
- another Docker process: start what is on the saved list and is stopped now,
  databases first, and then save the new list. What fails is tried again every minute, five times in all.

It only ever runs `docker ps`, `docker inspect` and `docker start`. It never stops,
creates or removes anything, and it leaves alone: one-time jobs (no restart policy),
Swarm services (Swarm restarts those) and containers that were stopped before the crash.

    docker_recovery.py [--state FILE] [--pid-file FILE] [--dry-run]
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time

DATABASES = ('postgres', 'postgis', 'pgvector', 'mariadb', 'mysql', 'mongo', 'redis', 'valkey')
TRIES = 5
RESTARTING = ('always', 'unless-stopped', 'on-failure')


def docker(*args, timeout=60):
    result = subprocess.run(['docker', *args], capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"docker {args[0]}: {result.stderr.strip()[:300]}")
    return result.stdout


def engine_identity(pid_file):
    """The Docker process and its start time, so that a reused process ID can't mislead."""
    pid = int(Path(pid_file).read_text())
    stat = Path(f'/proc/{pid}/stat').read_text()
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    return f"{boot}:{pid}:{stat.rsplit(')', 1)[1].split()[19]}"


def inspect_all():
    ids = docker('ps', '-aq', '--no-trunc').split()
    found = []
    for start in range(0, len(ids), 50):
        batch = ids[start:start + 50]
        try:
            found += json.loads(docker('inspect', '--type', 'container', *batch))
        except RuntimeError:  # one was removed in between: ask one by one
            for one in batch:
                try:
                    found += json.loads(docker('inspect', '--type', 'container', one))
                except RuntimeError:
                    pass
    return found


def eligible(container):
    labels = container['Config'].get('Labels') or {}
    policy = container['HostConfig']['RestartPolicy']['Name']
    return policy in RESTARTING and 'com.docker.swarm.service.id' not in labels


def is_database(container):
    labels = container['Config'].get('Labels') or {}
    text = f"{container['Config']['Image']} {labels.get('com.docker.compose.service', '')}".lower()
    return any(name in text for name in DATABASES + ('db', 'database'))


def running_ids(containers):
    return sorted(c['Id'] for c in containers if c['State']['Running'] and eligible(c))


def to_start(saved_ids, containers):
    saved = set(saved_ids)
    stopped = [c for c in containers
               if c['Id'] in saved and eligible(c) and c['State']['Status'] == 'exited']
    return sorted(stopped, key=lambda c: (not is_database(c), c['State']['StartedAt']))


def wait_ready(ids, seconds=90):
    deadline = time.monotonic() + seconds
    while ids and time.monotonic() < deadline:
        states = json.loads(docker('inspect', '--type', 'container', *ids))
        ids = [c['Id'] for c in states
               if (c['State'].get('Health') or {}).get('Status') == 'starting']
        if ids:
            time.sleep(2)


def save(path, data):
    temporary = path.with_suffix('.tmp')
    with open(temporary, 'w') as file:
        os.chmod(temporary, 0o600)
        file.write(json.dumps(data))
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)


def load(path):
    """The saved list, or None when there is none or it can't be read."""
    try:
        saved = json.loads(path.read_text())
        if isinstance(saved['engine'], str) and isinstance(saved['running'], list):
            return saved
        raise ValueError('unexpected content')
    except FileNotFoundError:
        return None
    except (ValueError, KeyError, TypeError) as error:
        print(f'The saved list is unreadable ({error}). Starting a new one.', flush=True)
        return None


def recover(ids, containers, dry_run):
    """Start what is on the list and stopped. Returns the IDs that did not start."""
    waiting = to_start(ids, containers)
    print(f'{len(waiting)} container(s) to start again.', flush=True)
    failed = []
    databases = [c for c in waiting if is_database(c)]
    others = [c for c in waiting if not is_database(c)]
    for group in (databases, others):
        started = []
        for container in group:
            name = container['Name'].lstrip('/')
            if dry_run:
                print(f'would start {name}', flush=True)
                continue
            try:
                docker('start', container['Id'])
                started.append(container['Id'])
                print(f'started {name}', flush=True)
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                failed.append(container['Id'])
                print(f'FAILED {name}: {error}', flush=True)
        if group is databases:
            wait_ready(started)
    return failed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--state', type=Path, default=Path('/var/lib/docker-recovery/state.json'))
    parser.add_argument('--pid-file', default='/run/docker.pid')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    args.state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(args.state.with_suffix('.lock'), 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        try:
            engine = engine_identity(args.pid_file)
        except (OSError, ValueError):
            print('Docker is not running. The saved list stays as it is.', flush=True)
            return 0
        saved = load(args.state)
        containers = inspect_all()
        failed, tries = [], 0
        if saved and saved['engine'] != engine:
            print('Docker restarted.', flush=True)
            tries = 1
            # What still waited for another try counts too, or a second crash would lose it.
            failed = recover(saved['running'] + saved.get('retry', []), containers, args.dry_run)
        elif saved and saved.get('retry'):
            tries = saved.get('tries', TRIES) + 1
            print(f'Try {tries} of {TRIES}.', flush=True)
            failed = recover(saved['retry'], containers, args.dry_run)
        if failed and tries >= TRIES:
            names = [c['Name'].lstrip('/') for c in containers if c['Id'] in failed]
            print(f"GAVE UP, a person must look at: {', '.join(sorted(names))}", flush=True)
        if args.dry_run:
            print(f'would save {len(running_ids(containers))} running container(s)', flush=True)
            return 0
        containers = inspect_all()
        try:
            if engine != engine_identity(args.pid_file):
                return 0  # Docker restarted while we looked: keep the old list, look again
        except (OSError, ValueError):
            return 0
        save(args.state, {'engine': engine, 'running': running_ids(containers),
                          'retry': failed if tries < TRIES else [], 'tries': tries})
        return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
