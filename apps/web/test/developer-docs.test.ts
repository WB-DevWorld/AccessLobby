import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { developerEnvironments, developerPages, endpoints, errorHelp, publishedContract } from '../lib/developer-docs';

test('every error the API description lists is explained, and nothing else is', () => {
  const listed = new Set(endpoints.flatMap(endpoint => endpoint.errors.flatMap(error => error.codes)));
  assert.deepEqual(Object.keys(errorHelp).sort(), [...listed].sort());
});

test('each endpoint has its own address and the credential it needs', () => {
  assert.equal(new Set(endpoints.map(endpoint => endpoint.id)).size, endpoints.length);
  const needs = Object.fromEntries(endpoints.map(endpoint => [endpoint.path, endpoint.credential]));
  assert.equal(needs['/v1/me'], 'Access token');
  assert.equal(needs['/v1/peer-sessions/status'], 'Session receipt');
  assert.equal(needs['/v1/consumer-capabilities'], 'None');
  assert.equal(needs['/v1/machine-passes'], 'Service token');
  assert.equal(needs['/v1/machine-entry'], 'Pass, or service token');
});

test('the published file names both real servers and no internal note', () => {
  assert.deepEqual(publishedContract.servers.map(server => server.url), developerEnvironments.map(environment => environment.api));
  assert.doesNotMatch(JSON.stringify(publishedContract), /\bADR\b|PROPOSED|PENDING|docs\/|main\.ts/);
});

test('developer pages exist and the guide calls only described endpoints', () => {
  for (const page of developerPages) assert(existsSync(new URL(`../app${page.href}/page.tsx`, import.meta.url)), page.href);
  for (const page of ['connect', 'services', 'moving', 'outages']) {
    const guide = readFileSync(new URL(`../app/developers/${page}/page.tsx`, import.meta.url), 'utf8');
    const called = [...guide.replaceAll("{'{", '{').replaceAll("}'}", '}').matchAll(/\/v1\/(?:[a-z/-]|\{clientId\})+/g)].map(match => match[0]);
    assert(called.length >= ({ connect: 4, outages: 0 }[page] ?? 1), page);
    for (const path of called) assert(endpoints.some(endpoint => endpoint.path === path), `${page}: ${path}`);
  }
});
