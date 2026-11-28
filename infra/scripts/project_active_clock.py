#!/usr/bin/env python3
"""Observed project-clock accounting; never charges an unobserved wall-time gap."""
import argparse
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import tempfile


def instant(value):
    if not isinstance(value, str) or not value.endswith('Z'):
        raise ValueError('UTC second timestamp required')
    parsed = datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    return int(parsed.timestamp())


def summary(ledger):
    if ledger.get('contract') != 'accesslobby.project-active-clock.v1':
        raise ValueError('unsupported clock contract')
    allowance = ledger['allowance_seconds']
    if type(allowance) is not int or allowance != 72 * 60 * 60:
        raise ValueError('unexpected shared allowance')
    start, as_of = instant(ledger['mission_start_observed_at']), instant(ledger['as_of'])
    if as_of < start:
        raise ValueError('checkpoint precedes mission')
    intervals, exact_intervals, uncertain, workers, corrections, ids = [], [], [], {}, {}, set()
    for row in ledger['workers']:
        key, worker = row['interval_id'], row['worker']
        if not isinstance(key, str) or not isinstance(worker, str) or not worker or key in ids:
            raise ValueError('invalid or duplicate worker interval')
        ids.add(key)
        began = instant(row['start'])
        observed = instant(row['last_observed_at'])
        ended = instant(row['end']) if row.get('end') is not None else observed
        if not start <= began <= observed <= ended <= as_of:
            raise ValueError('invalid or unobserved interval boundary')
        if row.get('end') is None and row.get('state') != 'active':
            raise ValueError('inactive interval needs an explicit end')
        if row.get('end') is not None and (row.get('state') == 'active' or ended != observed):
            raise ValueError('active interval cannot already be closed')
        workers.setdefault(worker, []).append((began, ended))
        intervals.append((began, ended))
        excluded = row.get('unpositioned_unattended_seconds', 0)
        if type(excluded) not in (int, float) or not math.isfinite(excluded) or not 0 <= excluded <= ended - began:
            raise ValueError('invalid measured unattended effort')
        if excluded:
            uncertain.append((began, ended))
            corrections[worker] = corrections.get(worker, 0) + excluded
        else:
            exact_intervals.append((began, ended))
    for rows in workers.values():
        rows.sort()
        if any(left[1] > right[0] for left, right in zip(rows, rows[1:])):
            raise ValueError('overlapping intervals for one worker')
    def merged(rows):
        union = []
        for began, ended in sorted(rows):
            if union and began <= union[-1][1]:
                union[-1] = (union[-1][0], max(union[-1][1], ended))
            else:
                union.append((began, ended))
        return union
    exact_union = merged(exact_intervals)
    # A measured wait with unknown UTC position can correct worker effort only
    # when another exactly measured lane covers its entire enclosing interval.
    # Otherwise its effect on the shared clock is unknown: refuse to invent it.
    for began, ended in uncertain:
        covered = sum(max(0, min(ended, right) - max(began, left)) for left, right in exact_union)
        if covered != ended - began:
            raise ValueError('unpositioned wait needs exact coverage from another active lane')
    union = merged(intervals)
    active = sum(ended - began for began, ended in union)
    return {'as_of': ledger['as_of'], 'project_active_seconds': active,
            'remaining_seconds': max(0, allowance - active), 'allowance_exceeded': active > allowance,
            'worker_active_seconds': {worker: round(sum(b - a for a, b in rows) - corrections.get(worker, 0), 3)
                                      for worker, rows in sorted(workers.items())}}


def save(path, ledger):
    if path.is_symlink() or not path.is_file():
        raise ValueError('existing regular clock ledger required')
    report = summary(ledger)
    ledger.update({key: report[key] for key in ('project_active_seconds', 'remaining_seconds')})
    fd, temporary = tempfile.mkstemp(prefix='.active-clock-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as handle:
            json.dump(ledger, handle, indent=2)
            handle.write('\n')
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ledger', type=Path)
    parser.add_argument('operation', choices=['report', 'observe', 'pause', 'resume'])
    parser.add_argument('--worker')
    parser.add_argument('--at', help='Actual observed UTC second, never inferred from message gaps')
    parser.add_argument('--task', action='append', default=[])
    parser.add_argument('--note', default='Observed worker boundary')
    args = parser.parse_args()
    ledger = json.loads(args.ledger.read_text())
    summary(ledger)
    if args.operation == 'report':
        print(json.dumps(summary(ledger), sort_keys=True))
        return
    if not args.worker or not args.at:
        parser.error('mutations require --worker and an actual observed --at')
    if instant(args.at) < instant(ledger['as_of']):
        parser.error('checkpoint cannot move backwards')
    active = [row for row in ledger['workers'] if row['worker'] == args.worker and row.get('end') is None]
    if args.operation == 'resume':
        if active or not args.task:
            parser.error('resume requires tasks and no existing active worker interval')
        ledger['workers'].append({'interval_id': f'{args.worker}-{len(ledger["workers"]) + 1:04}',
            'worker': args.worker, 'session': ledger['mission_id'], 'task_ids': args.task,
            'start': args.at, 'end': None, 'last_observed_at': args.at, 'state': 'active', 'provenance': args.note})
    else:
        if len(active) != 1:
            parser.error('exactly one active worker interval required')
        row = active[0]
        if instant(args.at) < instant(row['last_observed_at']):
            parser.error('worker observation cannot move backwards')
        row['last_observed_at'] = args.at
        if args.operation == 'pause':
            row.update(end=args.at, state='paused')
    ledger['as_of'] = args.at
    report = summary(ledger)
    ledger['checkpoints'].append({**report, 'worker': args.worker, 'operation': args.operation, 'note': args.note})
    print(json.dumps(save(args.ledger, ledger), sort_keys=True))


if __name__ == '__main__':
    main()
