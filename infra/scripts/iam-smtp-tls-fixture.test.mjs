import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import net from 'node:net';
import tls from 'node:tls';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, chmod, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSmtpTlsCertificates, createSmtpTlsPeer, assertSmtpTlsCase } from './iam-smtp-tls-fixture.mjs';

let directory, certificates;
const recipient = 'al-smtp-unit@example.test', username = 'al-smtp-unit', password = 'a'.repeat(64);
before(async () => {
  directory = await mkdtemp(join(homedir(), '.accesslobby-smtp-tls-unit-'));
  certificates = await createSmtpTlsCertificates(directory);
});
after(async () => { if (directory) await rm(directory, { recursive: true, force: false }); });

async function smtp(port) {
  let socket = net.connect({ host: '127.0.0.1', port }), buffer = '', current = [], queued = [], waiting;
  socket.on('error', () => {});
  function onData(chunk) {
    buffer += chunk.toString('latin1'); let end;
    while ((end = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 2); current.push(line);
      if (/^\d{3} /.test(line)) {
        const result = current.join('\n'); current = [];
        if (waiting) { const done = waiting; waiting = undefined; done(result); } else queued.push(result);
      }
    }
  }
  const read = () => queued.length ? Promise.resolve(queued.shift()) : new Promise((done, reject) => {
    const timeout = setTimeout(() => { waiting = undefined; reject(new Error('owned_smtp_reply_timeout')); }, 3000);
    waiting = value => { clearTimeout(timeout); done(value); };
  });
  socket.on('data', onData); await read();
  const command = async value => { socket.write(value + '\r\n'); return read(); };
  return { command,
    async upgrade(ca) {
      assert.match(await command('EHLO fixture'), /STARTTLS/); assert.match(await command('STARTTLS'), /^220 /);
      assert.equal(buffer.length, 0); assert.equal(queued.length, 0); socket.removeListener('data', onData);
      socket = tls.connect({ socket, host: 'localhost', ca, rejectUnauthorized: true, minVersion: 'TLSv1.2' });
      socket.on('error', () => {}); await once(socket, 'secureConnect'); assert.equal(socket.authorized, true);
      socket.on('data', onData);
    }, close() { socket.destroy(); },
  };
}
const peer = kind => createSmtpTlsPeer({ ...certificates.cases[kind], recipient, username, password });
const auth = () => 'AUTH PLAIN ' + Buffer.from('\0' + username + '\0' + password).toString('base64');

test('actual trusted STARTTLS delivers only an owned authenticated recipient and retains counts, not message or credential content', async () => {
  const server = await peer('trusted_matching_host'), client = await smtp(server.port);
  try {
    assert.match(await client.command('EHLO fixture'), /STARTTLS/);
    assert.match(await client.command(auth()), /^530 /);
    const before = server.snapshot(); assert.equal(before.authenticationAccepted, 0);
    await client.upgrade(certificates.publicCa);
    assert.doesNotMatch(await client.command('EHLO fixture'), /STARTTLS/);
    assert.match(await client.command(auth()), /^235 /);
    assert.match(await client.command('MAIL FROM:<al-smtp-fixture@example.test>'), /^250 /);
    assert.match(await client.command('RCPT TO:<unowned@example.test>'), /^550 /);
    assert.match(await client.command('DATA'), /^503 /);
    assert.match(await client.command('RCPT TO:<' + recipient + '>'), /^250 /);
    assert.match(await client.command('DATA'), /^354 /);
    assert.match(await client.command('Subject: owned fixture\r\n\r\nSynthetic test content\r\n.'), /^250 /);
    const snapshot = server.snapshot(); assert.equal(snapshot.messages, 1); assert.equal(snapshot.rejectedRecipients, 1);
    assert.equal(snapshot.authenticationAccepted, 1); assert(snapshot.encryptedGreetings > 0);
    const encoded = JSON.stringify(snapshot);
    for (const secret of [password, recipient, 'Synthetic test content', 'Subject:', 'PRIVATE KEY']) assert(!encoded.includes(secret));
  } finally { client.close(); await server.close(); }
});

test('actual certificate trusted by the CA but wrong for the configured host fails before AUTH or message commands', async () => {
  const server = await peer('trusted_wrong_host'), client = await smtp(server.port);
  try {
    await assert.rejects(client.upgrade(certificates.publicCa), error => error.code === 'ERR_TLS_CERT_ALTNAME_INVALID');
    assertSmtpTlsCase('trusted_wrong_host', 500, server.snapshot());
  } finally { client.close(); await server.close(); }
});

test('actual correctly named certificate from a different CA fails before AUTH or message commands', async () => {
  const server = await peer('untrusted_matching_host'), client = await smtp(server.port);
  try {
    await assert.rejects(client.upgrade(certificates.publicCa), error =>
      ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(error.code));
    assertSmtpTlsCase('untrusted_matching_host', 500, server.snapshot());
  } finally { client.close(); await server.close(); }
});

test('refusal evidence cannot pass because the engine was unauthorized, never contacted TLS or transmitted credentials', () => {
  const refused = { connections: 1, greetings: 1, starttls: 1, auth: 0, authenticationAccepted: 0,
    mail: 0, rcpt: 0, data: 0, messages: 0, messageBytes: 0, tlsProtocols: [] };
  assertSmtpTlsCase('trusted_wrong_host', 500, refused);
  assert.throws(() => assertSmtpTlsCase('trusted_wrong_host', 401, refused));
  for (const changed of [{ connections: 0 }, { starttls: 0 }, { auth: 1 }, { mail: 1 }, { rcpt: 1 }, { data: 1 }, { messages: 1 }]) {
    assert.throws(() => assertSmtpTlsCase('trusted_wrong_host', 500, { ...refused, ...changed }));
  }
  assert.throws(() => assertSmtpTlsCase('trusted_matching_host', 204, refused));
});

test('fixture refuses real recipients and unprotected or existing certificate directories before use', async () => {
  await assert.rejects(createSmtpTlsPeer({ ...certificates.cases.trusted_matching_host, recipient: 'real@example.com', username, password }));
  await assert.rejects(createSmtpTlsCertificates(directory), /New empty/);
  const publicDirectory = await mkdtemp(join(homedir(), '.accesslobby-smtp-public-unit-'));
  try {
    await chmod(publicDirectory, 0o755); await assert.rejects(createSmtpTlsCertificates(publicDirectory));
    assert.deepEqual(await readdir(publicDirectory), []);
  } finally { await rm(publicDirectory, { recursive: true, force: false }); }
});

test('the actual native image entrypoint refuses non-CI before external tools or fixture setup', async () => {
  const output = join(directory, 'outside-ci-output');
  await assert.rejects(promisify(execFile)(process.execPath, [fileURLToPath(new URL('./iam-smtp-tls-smoke.mjs', import.meta.url))], {
    env: { PATH: '/nonexistent', HOME: homedir(), LANG: 'C.UTF-8', IAM_SMTP_TLS_OUTPUT: output }, timeout: 5000, maxBuffer: 8192,
  }), error => error.code === 1);
  const value = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
  assert.equal(value.passed, false); assert.deepEqual(value.failure, { phase: 'prerequisites', category: 'AssertionError' });
  assert.equal(value.imageId, undefined); assert.equal(value.engineVersion, undefined);
  assert.deepEqual(value.cases, []); assert.deepEqual(value.cleanup, { passed: true, failedSteps: [] });
});
