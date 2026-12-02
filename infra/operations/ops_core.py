"""Protected host operations primitives. Never print subprocess output or secrets."""
from __future__ import annotations

import contextlib
import datetime as dt
import fcntl
import functools
import hashlib
import json
import math
import os
from pathlib import Path
import re
import selectors
import signal
import stat
import subprocess
import time
import threading
import uuid

CONTRACT = 'accesslobby.operations.v1'


class OpsError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


@contextlib.contextmanager
def absolute_timeout(seconds):
    """Linux host runners use a real wall deadline, including slow I/O/DNS."""
    if threading.current_thread() is not threading.main_thread():
        raise OpsError('main_thread_operation_required')
    previous_handler = signal.getsignal(signal.SIGALRM)
    previous_delay, previous_interval = signal.getitimer(signal.ITIMER_REAL)
    started = time.monotonic()
    def expired(_number, _frame):
        raise OpsError('operation_timed_out')
    signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, min(seconds, previous_delay) if previous_delay > 0 else seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)
        if previous_delay > 0:
            signal.setitimer(signal.ITIMER_REAL, max(0.000001, previous_delay - (time.monotonic() - started)), previous_interval)


def bounded(seconds):
    def decorate(function):
        @functools.wraps(function)
        def call(*args, **kwargs):
            with absolute_timeout(seconds):
                return function(*args, **kwargs)
        return call
    return decorate


def utc_now():
    return dt.datetime.now(dt.timezone.utc)


def timestamp(value=None):
    return (value or utc_now()).isoformat(timespec='seconds').replace('+00:00', 'Z')


def exact(value, required, optional=()):
    if not isinstance(value, dict) or set(value) - set(required) - set(optional) or set(required) - set(value):
        raise OpsError('invalid_configuration')
    return value


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise OpsError('invalid_configuration')
    return value


def secure_path(value, *, private=True, directory=False):
    path = Path(value)
    if not path.is_absolute() or '..' in path.parts:
        raise OpsError('protected_path_required')
    for item in reversed((path, *path.parents)):
        info = item.lstat()
        if stat.S_ISLNK(info.st_mode) or info.st_uid not in {0, os.geteuid()}:
            raise OpsError('unsafe_protected_path')
        # Root-owned sticky shared parents cannot rename another owner's child.
        sticky_parent = item != path and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
        if info.st_mode & 0o022 and not sticky_parent:
            raise OpsError('unsafe_protected_path')
    info = path.lstat()
    if (directory and not stat.S_ISDIR(info.st_mode)) or (not directory and not stat.S_ISREG(info.st_mode)):
        raise OpsError('unsafe_protected_path')
    if private and info.st_mode & 0o077:
        raise OpsError('private_permissions_required')
    return path


def read_private(path, limit=65536):
    path = secure_path(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        if before.st_size > limit:
            raise OpsError('protected_input_too_large')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            value = stream.read(limit + 1)
        after = os.fstat(fd)
        current = path.lstat()
        identity = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        if len(value) > limit or identity(before) != identity(after) or identity(after) != identity(current):
            raise OpsError('protected_input_changed')
        return value
    finally:
        os.close(fd)


def read_json(path, limit=65536):
    def unique_fields(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('duplicate field')
            value[key] = item
        return value
    def finite_constant(_value):
        raise ValueError('nonfinite constant')
    def finite_float(value):
        result = float(value)
        if not math.isfinite(result):
            raise ValueError('nonfinite number')
        return result
    try:
        return json.loads(read_private(path, limit), object_pairs_hook=unique_fields,
                          parse_constant=finite_constant, parse_float=finite_float)
    except (ValueError, UnicodeError) as error:
        raise OpsError('invalid_protected_json') from error


def load_config(path):
    config = exact(read_json(path), ['contract', 'environment', 'source', 'state_dir', 'work_dir', 'tools'],
                   ['databases', 'configuration_files', 'encryption_certificate', 's3', 'monitor', 'smtp'])
    if config['contract'] != CONTRACT or not re.fullmatch(r'[a-z][a-z0-9-]{1,39}', config['environment']) or not re.fullmatch(r'[0-9a-f]{40}', config['source']):
        raise OpsError('invalid_configuration')
    for key in ['state_dir', 'work_dir']:
        secure_path(config[key], directory=True)
    exact(config['tools'], [], ['pg_dump', 'pg_restore', 'psql', 'openssl', 'docker'])
    for value in config['tools'].values():
        secure_path(value, private=False)
        if not os.access(value, os.X_OK):
            raise OpsError('tool_not_executable')
    return config


def atomic_json(path, value):
    path = Path(path)
    secure_path(path.parent, directory=True)
    if path.exists() or path.is_symlink():
        secure_path(path)
    temporary = path.parent / ('.pending-' + uuid.uuid4().hex)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'w', closefd=False) as stream:
            json.dump(value, stream, sort_keys=True, separators=(',', ':'))
            stream.write('\n')
            stream.flush()
            os.fsync(fd)
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        os.close(fd)
        temporary.unlink(missing_ok=True)


@contextlib.contextmanager
def task_lock(state_dir, task):
    path = Path(state_dir) / (task + '.lock')
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        secure_path(path)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise OpsError('operation_already_running') from error
        yield
    finally:
        os.close(fd)


def digest_file(path):
    digest = hashlib.sha256()
    size = 0
    with open(path, 'rb') as stream:
        while block := stream.read(1024 * 1024):
            digest.update(block)
            size += len(block)
    return digest.hexdigest(), size


def run_tool(arguments, *, timeout=300, env=None, output_limit=65536, watch=None, size_limit=None, combine_stderr=False):
    """No shell, inherited credentials, stderr export or unbounded child lifetime."""
    environment = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'HOME': '/nonexistent'}
    if env:
        environment.update(env)
    process = subprocess.Popen(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT if combine_stderr else subprocess.DEVNULL, env=environment, start_new_session=True)
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ)
    deadline, output = time.monotonic() + timeout, bytearray()
    try:
        while selector.get_map():
            if time.monotonic() >= deadline:
                raise OpsError('operation_timed_out')
            if watch is not None and Path(watch).exists() and Path(watch).stat().st_size > size_limit:
                raise OpsError('backup_size_limit_exceeded')
            for key, _ in selector.select(min(0.1, max(0, deadline - time.monotonic()))):
                block = os.read(key.fd, 65536)
                if not block:
                    selector.unregister(key.fd)
                    continue
                output.extend(block)
                if len(output) > output_limit:
                    raise OpsError('tool_output_limit_exceeded')
        process.wait(timeout=max(0.01, deadline - time.monotonic()))
        if process.returncode:
            raise OpsError('operation_command_failed')
        return bytes(output)
    except BaseException:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        raise
    finally:
        selector.close()
        process.stdout.close()


def database_env(config, kind):
    db = exact(config['databases'][kind], ['service', 'service_file', 'passfile'], ['max_bytes'])
    if not re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_-]{0,39}', db['service']):
        raise OpsError('invalid_database_service')
    secure_path(db['service_file'])
    secure_path(db['passfile'])
    return db, {'PGSERVICEFILE': db['service_file'], 'PGPASSFILE': db['passfile'], 'PGCONNECT_TIMEOUT': '10', 'PGOPTIONS': '-c statement_timeout=900000'}


def tmpfs_required(path):
    """Plaintext dumps/configuration may exist only in protected RAM storage."""
    target = str(Path(path).resolve())
    matches = []
    with open('/proc/self/mountinfo', encoding='utf-8') as stream:
        for line in stream:
            left, right = line.rstrip().split(' - ', 1)
            mount = left.split()[4].replace('\\040', ' ')
            if target == mount or target.startswith(mount.rstrip('/') + '/'):
                matches.append((len(mount), right.split()[0]))
    if not matches or max(matches)[1] != 'tmpfs':
        raise OpsError('protected_tmpfs_required')
