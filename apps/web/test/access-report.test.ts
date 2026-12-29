import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessReportContract, accessReportCsv, handleAccessReportExport, parseAccessReport } from '../lib/access-report';
import { accountLoginReturn } from '../lib/auth-return';

const org = '1f2e3d4c-5b6a-4789-8abc-def012345678', inst = '7c0d3b1e-5f43-4d0a-9a49-3a57f1b0c111';
const person = '9b8a7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d', other = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const row = { installationId: inst, applicationName: 'Studio', personId: person, role: 'member', job: 'Sales', participant: null,
  capability: 'studio.write', sourceKind: 'group', groupName: 'Editors', expiresAt: '2027-02-01T00:00:00Z' };
const body = { contract: accessReportContract, organizationId: org, organizationName: 'Harbour Clinic', generatedAt: '2026-12-24T10:00:00Z', truncated: false,
  apps: [{ installationId: inst, applicationName: 'Studio', people: 2 }],
  rows: [row, { ...row, personId: other, role: 'member', job: null, participant: { kind: 'supplier', supplierName: '=HYPERLINK("x"), Ltd', endsAt: '2027-01-10T00:00:00Z' },
    capability: 'studio.publish', sourceKind: 'delegated', groupName: undefined }] };

test('the access report is read against its contract and scope; anything unexpected is not shown as fine (RPT-001)', () => {
  const report = parseAccessReport(JSON.parse(JSON.stringify(body)), org)!;
  assert.equal(report.rows.length, 2); assert.equal(report.rows[1]!.participant!.kind, 'supplier');
  for (const broken of [{ ...body, contract: 'x' }, { ...body, organizationId: inst }, { ...body, rows: [{ ...row, capability: 'admin' }] },
    { ...body, rows: [{ ...row, installationId: org }] }, { ...body, rows: [{ ...row, role: 'god' }] }, { ...body, truncated: 'no' }]) {
    assert.equal(parseAccessReport(broken, org), null);
  }
  const csv = accessReportCsv(report);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'App,Name,AccessLobby ID,Role,Job,Guest or supplier,Supplier,Guest or supplier until,Access,Why,Until');
  assert.ok(lines[1]!.includes('Through a group: Editors'));
  assert.ok(lines[2]!.includes(`"'=HYPERLINK(""x""), Ltd"`), 'A value a spreadsheet could run is shown as text');
  assert.equal(accountLoginReturn(`/organizations/${org}/apps/report`), `/organizations/${org}/apps/report`);
});

test('the CSV download needs a signed-in owner or administrator and never passes a query on', async () => {
  const ready = async () => ({ state: 'ready', person: { id: person, status: 'active' } }) as never;
  const calls: string[] = [];
  const api = async (path: string) => { calls.push(path); return new Response(JSON.stringify(body), { status: 200 }); };
  const url = `https://accesslobby.example.test/organizations/${org}/apps/report/export`;
  let response = await handleAccessReportExport(new Request(url), org, { getIdentity: ready, api });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(response.headers.get('x-accesslobby-export-count'), '2');
  assert.equal(calls.length, 2); assert.equal(calls[0], `/v1/organizations/${org}/access-report`);
  assert.match(calls[1]!, new RegExp(`^/v1/organizations/${org}/member-names\\?ids=`), 'names are read in one call');
  response = await handleAccessReportExport(new Request(`${url}?x=1`), org, { getIdentity: ready, api });
  assert.equal(response.status, 400);
  response = await handleAccessReportExport(new Request(url), org, { getIdentity: ready, api: async () => new Response('{}', { status: 404 }) });
  assert.equal(response.status, 404); assert.equal(response.headers.get('x-accesslobby-export-error'), 'organization_not_found');
  response = await handleAccessReportExport(new Request(url), org, { getIdentity: async () => ({ state: 'signed-out' }) as never, api });
  assert.equal(response.status, 401);
  response = await handleAccessReportExport(new Request(url), org, { getIdentity: ready, api: async () => new Response('{"contract":"x"}', { status: 200 }) });
  assert.equal(response.status, 503, 'A reply that does not match the contract is never offered as a file');
});
