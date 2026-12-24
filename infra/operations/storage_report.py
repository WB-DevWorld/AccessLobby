"""Read-only storage scan and dry-run plan for one Docker host.

It sends only GET requests, from a fixed list, to the local Docker engine. It has
no way to remove, stop or change anything. Unknown items are always protected.
See docs/runbooks/storage-lifecycle.md.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import http.client
import json
import os
from pathlib import Path
import re
import socket
import sys

from ops_core import OpsError, atomic_json, exact, integer, read_json, read_private, secure_path, task_lock, timestamp, utc_now

POLICY = 'accesslobby.storage-policy.v1'
REPORT = 'accesslobby.storage-report.v1'
API = '/v1.47'
READS = {'info': '/info', 'containers': '/containers/json?all=1', 'images': '/images/json?shared-size=1',
         'volumes': '/volumes', 'services': '/services', 'usage': '/system/df?type=build-cache&type=volume'}
RESPONSE_LIMIT = 64 * 1024 * 1024
REPOSITORY = re.compile(r'[a-z0-9][a-z0-9.-]*(?::\d{1,5})?(?:/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)+')
IMAGE_ID = re.compile(r'sha256:[0-9a-f]{64}')


class Engine:
    """The Docker engine on its local socket. GET only, by construction."""

    def __init__(self, path='/var/run/docker.sock', timeout=120):
        self.path, self.timeout = str(path), timeout

    def request(self, method, target):
        connection = http.client.HTTPConnection('localhost', timeout=self.timeout)
        connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.sock.settimeout(self.timeout)
        try:
            connection.sock.connect(self.path)
            connection.request(method, target)
            response = connection.getresponse()
            body = response.read(RESPONSE_LIMIT + 1)
            if len(body) > RESPONSE_LIMIT:
                raise OpsError('engine_response_too_large')
            return response.status, body
        except (OSError, http.client.HTTPException) as error:
            raise OpsError('engine_unavailable') from error
        finally:
            connection.close()

    def read(self, name):
        status, body = self.request('GET', API + READS[name])
        if status != 200:
            raise OpsError('engine_read_failed')
        try:
            return json.loads(body)
        except ValueError as error:
            raise OpsError('invalid_engine_response') from error


def load_policy(path):
    """The limits here are floors: a policy can be stricter, never looser."""
    policy = exact(read_json(path), ['contract', 'environment', 'repositories', 'keep_releases',
                                     'minimum_age_hours', 'quiet_minutes', 'state_dir'])
    if policy['contract'] != POLICY or policy['environment'] not in {'staging', 'production', 'rehearsal'}:
        raise OpsError('invalid_configuration')
    repositories = policy['repositories']
    if (not isinstance(repositories, list) or not repositories or len(set(map(str, repositories))) != len(repositories)
            or not all(isinstance(item, str) and REPOSITORY.fullmatch(item) for item in repositories)):
        raise OpsError('invalid_configuration')
    integer(policy['keep_releases'], 2, 50)
    integer(policy['minimum_age_hours'], 24, 24 * 365)
    integer(policy['quiet_minutes'], 10, 24 * 60)
    secure_path(policy['state_dir'], directory=True)
    return policy


def repository(reference):
    """`host:port/name` out of `host:port/name:tag` or `host:port/name@sha256:...`."""
    name = reference.split('@', 1)[0]
    head, _, tail = name.rpartition('/')
    return (head + '/' if head else '') + tail.split(':', 1)[0]


def names(image, field):
    return [item for item in image.get(field) or [] if '<none>' not in item]


def scan(engine):
    """Only the fields the plan needs: environment values and commands are dropped here."""
    try:
        info = engine.read('info')
        swarm = info.get('Swarm') or {}
        state = swarm.get('LocalNodeState', 'inactive')
        if state not in {'inactive', 'active'} or (state == 'active' and not swarm.get('ControlAvailable')):
            raise OpsError('service_list_unavailable')
        services = engine.read('services') if state == 'active' else []
        images = engine.read('images')
        # Read after the images: a container made in between is then still seen.
        containers = engine.read('containers')
        volumes = engine.read('volumes').get('Volumes') or []
        usage = engine.read('usage')
        return {
            'root': info['DockerRootDir'],
            # This image store also gives images that no registry holds a digest.
            'digests_prove_registry': not any('snapshotter' in str(value) for row in info.get('DriverStatus') or [] for value in row),
            'images': [{'id': item['Id'], 'tags': names(item, 'RepoTags'), 'digests': names(item, 'RepoDigests'),
                        'created': item['Created'], 'size': item['Size'], 'shared': item['SharedSize']} for item in images],
            'containers': [{'image': item['ImageID'], 'reference': item['Image'], 'state': item['State'],
                            'created': item['Created']} for item in containers],
            'services': [(service['Spec'].get('TaskTemplate') or {}).get('ContainerSpec', {}).get('Image', '') for service in services],
            'volumes': len(volumes),
            'volume_bytes': sum(max(0, (item.get('UsageData') or {}).get('Size', 0)) for item in usage.get('Volumes') or []),
            'cache_bytes': sum(item['Size'] for item in usage.get('BuildCache') or [] if not item.get('Shared')),
        }
    except (KeyError, TypeError, AttributeError) as error:
        raise OpsError('invalid_engine_response') from error


def in_use(image, state):
    references = set(image['tags']) | set(image['digests']) | {image['id']}
    used = [(item['image'], item['reference']) for item in state['containers']]
    if any(identity == image['id'] or reference in references for identity, reference in used):
        return True
    # A service pins `name:tag@digest`; a stopped one has no container at all.
    digests = {item.rpartition('@')[2] for item in image['digests']}
    return any(service in references or service.partition('@')[0] in references
               or ('@' in service and service.rpartition('@')[2] in digests) for service in state['services'])


def protection(image, state, owned, now):
    """Why this image must stay, or None if only its age and rank are left to judge."""
    repositories = {repository(item) for item in image['tags'] + image['digests']}
    if not IMAGE_ID.fullmatch(str(image['id'])):
        return 'unknown'
    if in_use(image, state):
        return 'in_use'
    if not repositories:
        return 'unknown'
    if not repositories <= owned:
        return 'other_owner'
    if not state['digests_prove_registry'] or not image['digests']:
        return 'no_registry_copy'
    if type(image['created']) is not int or not 0 < image['created'] <= now.timestamp():
        return 'unknown'
    return None


def plan(state, policy, now, since=None):
    """Return one decision per image. `since` maps an image to when it first became removable."""
    since, owned, decisions, ranks = since or {}, set(policy['repositories']), [], collections.Counter()
    for image in sorted(state['images'], key=lambda item: (item['created'] if type(item['created']) is int else 0, str(item['id'])), reverse=True):
        reason, first = protection(image, state, owned, now), None
        repositories = sorted({repository(item) for item in image['tags'] + image['digests']})
        if reason is None:
            for item in repositories:
                ranks[item] += 1
            if min(ranks[item] for item in repositories) <= policy['keep_releases']:
                reason = 'kept_release'
        if reason is None:
            first = min(since.get(image['id'], now), now)
            if now - first < dt.timedelta(hours=policy['minimum_age_hours']):
                reason = 'waiting'
        decisions.append({'id': image['id'], 'repositories': repositories, 'reason': reason or 'removable',
                          'since': first, 'size': max(0, image['size']), 'unshared': max(0, image['size'] - max(0, image['shared']))})
    return decisions


def quiet(state, policy, now):
    """False while a deployment may be running: a container was made a short time ago."""
    limit = now.timestamp() - policy['quiet_minutes'] * 60
    return all(type(item['created']) is int and item['created'] <= limit for item in state['containers'])


def report(state, policy, now, previous=None):
    since = {}
    if previous is not None:
        if previous.get('contract') != REPORT or previous.get('environment') != policy['environment']:
            raise OpsError('invalid_previous_report')
        try:
            since = {item['id']: dt.datetime.fromisoformat(item['since']) for item in previous['releases'] if item['since']}
        except (KeyError, TypeError, ValueError) as error:
            raise OpsError('invalid_previous_report') from error
    decisions = plan(state, policy, now, since)
    totals = collections.defaultdict(lambda: {'images': 0, 'unshared_bytes': 0})
    for item in decisions:
        totals[item['reason']]['images'] += 1
        totals[item['reason']]['unshared_bytes'] += item['unshared']
    disk = os.statvfs(state['root'])
    owned = set(policy['repositories'])
    return {
        'contract': REPORT, 'environment': policy['environment'], 'time': timestamp(now), 'dry_run': True,
        'quiet': quiet(state, policy, now),
        'disk': {'total_bytes': disk.f_blocks * disk.f_frsize, 'available_bytes': disk.f_bavail * disk.f_frsize,
                 'files_used_percent': round(100 * (1 - disk.f_ffree / disk.f_files), 1) if disk.f_files else None},
        'containers': dict(collections.Counter(item['state'] for item in state['containers'])),
        'volumes': {'count': state['volumes'], 'bytes': state['volume_bytes'], 'action': 'never'},
        'build_cache_bytes': state['cache_bytes'],
        'images': dict(totals),
        # Other teams' images appear only in the totals above.
        'releases': [{**item, 'since': item['since'] and item['since'].isoformat()} for item in decisions
                     if item['repositories'] and set(item['repositories']) <= owned],
    }


def summary(value):
    gigabytes = lambda size: f'{size / 1e9:.1f} GB'
    disk = value['disk']
    lines = [f"Storage report, {value['environment']}, {value['time']}. Dry run: nothing was changed.",
             f"Disk: {gigabytes(disk['available_bytes'])} free of {gigabytes(disk['total_bytes'])}.",
             f"Build cache: {gigabytes(value['build_cache_bytes'])}. Volumes: {value['volumes']['count']}, "
             f"{gigabytes(value['volumes']['bytes'])}, never removed."]
    lines += [f"Images, {reason}: {item['images']} ({gigabytes(item['unshared_bytes'])} not shared)."
              for reason, item in sorted(value['images'].items())]
    if not value['quiet']:
        lines.append('A container was made recently, so a cleanup would not run now.')
    return '\n'.join(lines)


def run(policy_path, engine, now=None):
    policy, now = load_policy(policy_path), now or utc_now()
    folder = Path(policy['state_dir'])
    latest, history = folder / 'storage-latest.json', folder / 'storage-history.jsonl'
    with task_lock(folder, 'storage-report'):
        previous = read_json(latest, 4 * 1024 * 1024) if latest.exists() or latest.is_symlink() else None
        value = report(scan(engine), policy, now, previous)
        atomic_json(latest, value)
        if history.exists() or history.is_symlink():
            read_private(history, 64 * 1024 * 1024)
        fd = os.open(history, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w') as stream:
            stream.write(json.dumps({key: item for key, item in value.items() if key != 'releases'}, sort_keys=True) + '\n')
    return value


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--policy', required=True)
    parser.add_argument('--socket', default='/var/run/docker.sock')
    options = parser.parse_args(arguments)
    try:
        print(summary(run(options.policy, Engine(options.socket))))
        return 0
    except OpsError as error:
        print(json.dumps({'contract': REPORT, 'error': error.code}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
