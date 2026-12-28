"""The one PostgreSQL image AccessLobby runs, read from the deployed Compose file.

compose.dokploy.yaml is the source of truth. test_postgres_image.py keeps every
other literal copy (workflows, other Compose files) identical to it.
"""
from pathlib import Path
import re

PINNED = re.compile(r'postgres:(17)\.([0-9]{1,2})@sha256:[0-9a-f]{64}')


def pinned_image(compose=None):
    source = compose or Path(__file__).resolve().parents[2] / 'compose.dokploy.yaml'
    references = set(re.findall(r'^\s+image: (?:\$\{DATABASE_IMAGE:-)?(postgres:[^\s}]+)}?$', source.read_text(), re.M))
    if len(references) != 1:
        raise ValueError('one_postgres_image_required')
    reference = references.pop()
    match = PINNED.fullmatch(reference)
    if not match:
        raise ValueError('digest_pinned_postgres_17_required')
    major, minor = match.groups()
    return reference, major + '.' + minor, int(major) * 10000 + int(minor)


POSTGRES_IMAGE, POSTGRES_VERSION, POSTGRES_VERSION_NUM = pinned_image()
# What an environment may still run until its next deploy. Remove an entry once
# staging and production both run the pinned image.
PREVIOUS_POSTGRES_IMAGES = frozenset({'postgres:17.11'})
