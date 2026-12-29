/** The one PostgreSQL image AccessLobby runs, read from compose.dokploy.yaml.
 * infra/operations/postgres_image.py is the Python counterpart. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const compose = readFileSync(new URL('../../compose.dokploy.yaml', import.meta.url), 'utf8');
const references = new Set([...compose.matchAll(/^\s+image: (?:\$\{DATABASE_IMAGE:-)?(postgres:[^\s}]+)}?$/gm)].map(match => match[1]));
assert.equal(references.size, 1, 'Compose must name exactly one PostgreSQL image');
export const [POSTGRES_IMAGE] = references;
const pinned = /^postgres:(17)\.([0-9]{1,2})@sha256:[0-9a-f]{64}$/.exec(POSTGRES_IMAGE);
assert(pinned, 'The PostgreSQL 17 image must be pinned by digest');
export const POSTGRES_VERSION = pinned[1] + '.' + pinned[2];
export const POSTGRES_VERSION_NUM = Number(pinned[1]) * 10000 + Number(pinned[2]);
