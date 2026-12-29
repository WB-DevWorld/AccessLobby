import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TLSSocket } from 'node:tls';
import { applicationRequestMail } from '../src/application-request-mail.js';
import { invitationMail, mailableOrganizationName } from '../src/invitation-mail.js';
import { mailConfig, smtpSender } from '../src/mail-sender.js';
import { parseHourlyMailLimit, parseWebOrigin } from '../src/mail-worker.js';

const invitation = { id: '6f1c1f2e-0000-4000-8000-000000000001', email: 'ada@example.test', organizationName: 'Ada & <Sons>',
  role: 'member' as const, expiresAt: new Date('2027-01-05T10:30:00Z') };

test('an invitation email names the organization safely, links to it and says what happens', () => {
  const mail = invitationMail(invitation, 'https://web.example.test', 2);
  assert.equal(mail.subject, 'You have been invited to join an organization on AccessLobby', 'the subject never carries a name someone typed');
  assert(mail.text.includes('“Ada & <Sons>”') && mail.html.includes('“Ada &#38; &#60;Sons&#62;”') && !mail.html.includes('<Sons>'));
  assert(mail.html.includes('href="https://web.example.test/invitations/6f1c1f2e-0000-4000-8000-000000000001"'));
  assert(mail.text.includes('5 January 2027 at 10:30 UTC')); assert(mail.text.includes('ignore it'));
  for (const name of ['Win at evil.example', 'https://evil', 'www.evil', 'mail me@evil', 'Call 020 7946 0000 now', 'x'.repeat(81)]) {
    assert.equal(mailableOrganizationName(name), null, name);
    assert(!invitationMail({ ...invitation, organizationName: name }, 'https://web.example.test', 1).html.includes(name));
  }
  for (const name of ['Example cooperative', 'St. Mary School', 'Class of 2026', 'Café Zoë']) assert.equal(mailableOrganizationName(name), name);
});

test('mail settings are complete or absent, and never echoed', () => {
  const full = { MAIL_SMTP_HOST: 'smtp.example.test', MAIL_SMTP_USERNAME: 'user', MAIL_SMTP_PASSWORD: 'private-value', MAIL_FROM: 'no-reply@example.test' };
  assert.equal(mailConfig({}), null);
  assert.equal(mailConfig({ ...Object.fromEntries(Object.keys(full).map(key => [key, ''])), MAIL_SMTP_PORT: '587' }), null);
  assert.equal(mailConfig(full)!.port, 587);
  for (const change of [{ MAIL_FROM: '' }, { MAIL_SMTP_PORT: '25' }, { MAIL_SMTP_HOST: 'bad host' }, { MAIL_FROM: 'A <a@b.test>' }, { MAIL_FROM: 'a@b.test\r\nBcc: c@d.test' }]) {
    assert.throws(() => mailConfig({ ...full, ...change }), (error: Error) => !error.message.includes('private-value'));
  }
  assert.equal(parseHourlyMailLimit(undefined), 60); assert.throws(() => parseHourlyMailLimit('0'));
  for (const origin of [undefined, 'http://web.example.test', 'https://web.example.test/path']) assert.throws(() => parseWebOrigin(origin));
});

/** A small local mail server: STARTTLS, sign-in and one scripted refusal. It delivers nowhere. */
async function mailServer(options: { cert: string; key: string; startTls?: boolean; password?: string; rcpt?: string; data?: string }) {
  const messages: string[] = [], plain: string[] = [];
  const serve = (socket: Socket, secure: boolean) => {
    let buffer = '', body: string | null = null;
    socket.on('error', () => {});
    const say = (line: string) => socket.write(line + '\r\n');
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (body !== null) {
          if (line !== '.') { body += line + '\n'; continue; }
          messages.push(body); body = null; say(options.data ?? '250 stored'); continue;
        }
        if (!secure) plain.push(line);
        const verb = line.toUpperCase();
        if (verb.startsWith('EHLO')) { socket.write('250-local\r\n' + (secure ? '250 AUTH PLAIN\r\n' : options.startTls === false ? '250 OK\r\n' : '250 STARTTLS\r\n')); }
        else if (verb === 'STARTTLS' && options.startTls === false) say('502 not supported');
        else if (verb === 'STARTTLS') {
          say('220 go'); socket.off('data', onData);
          serve(new TLSSocket(socket, { isServer: true, cert: options.cert, key: options.key }), true); return;
        } else if (verb.startsWith('AUTH PLAIN')) {
          const [, user, pass] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0');
          say(user === 'user' && pass === (options.password ?? 'secret') ? '235 ok' : '535 no');
        } else if (verb.startsWith('RCPT')) say(options.rcpt ?? '250 ok');
        else if (verb === 'DATA') { body = ''; say('354 go'); }
        else if (verb === 'QUIT') { say('221 bye'); socket.end(); }
        else say('250 ok');
      }
    };
    socket.on('data', onData);
    if (!secure) say('220 local');
  };
  const server = createServer(socket => serve(socket, false));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { messages, plain, config: { host: 'localhost', port, username: 'user', password: 'secret', from: 'no-reply@example.test' },
    close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

test('email leaves only over trusted TLS, and each failure is told apart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'al-mail-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost', '-keyout', join(directory, 'key'), '-out', join(directory, 'cert')], { stdio: 'ignore' });
    const cert = readFileSync(join(directory, 'cert'), 'utf8'), key = readFileSync(join(directory, 'key'), 'utf8');
    const mail = invitationMail(invitation, 'https://web.example.test', 1);
    const run = async (options: Partial<Parameters<typeof mailServer>[0]>, trusted = true) => {
      const server = await mailServer({ cert, key, ...options });
      try { return { outcome: await smtpSender(server.config, trusted ? { ca: cert } : {})(mail), ...server }; } finally { await server.close(); }
    };
    const sent = await run({});
    assert.equal(sent.outcome, 'sent'); assert.equal(sent.messages.length, 1);
    const header = sent.messages[0]!.replace(/\n (?=\S)/g, ' ').replace(/: +/g, ': ');
    assert.match(header, /^From: AccessLobby <no-reply@example\.test>$/m); assert.match(header, /^To: ada@example\.test$/m);
    assert.match(header, /^Auto-Submitted: auto-generated$/m);
    assert.match(header, /^Message-ID: <invitation-6f1c1f2e-0000-4000-8000-000000000001-1@example\.test>$/m);
    // NOTE-002: the email about new requests goes the same way.
    const server = await mailServer({ cert, key });
    try {
      const notice = applicationRequestMail('owner@example.test', [{ name: 'Stock <b>room</b>', people: 2, services: 0 }], 'https://web.example.test');
      assert.equal(await smtpSender(server.config, { ca: cert })(notice), 'sent');
      assert.match(server.messages[0]!, /^To: owner@example\.test$/m); assert.match(server.messages[0]!, /New requests for your apps on AccessLobby/);
      assert.match(notice.text, /Stock <b>room<\/b>: 2 people\n/); assert(!notice.html.includes('<b>room'));
    } finally { await server.close(); }
    assert(sent.plain.every(line => /^(EHLO|STARTTLS)/.test(line)), 'nothing but the greeting is sent before TLS');
    for (const [options, trusted, outcome] of [[{}, false, 'unavailable'], [{ startTls: false }, true, 'unavailable'], [{ password: 'other' }, true, 'unavailable'],
      [{ rcpt: '550 no such user' }, true, 'refused'], [{ rcpt: '451 later' }, true, 'retry'], [{ data: '554 not accepted' }, true, 'retry']] as const) {
      const result = await run(options, trusted);
      assert.equal(result.outcome, outcome, JSON.stringify([options, trusted]));
    }
    const closed = await mailServer({ cert, key }); await closed.close();
    assert.equal(await smtpSender(closed.config, { ca: cert })(mail), 'unavailable');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
