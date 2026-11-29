import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { createHumanMailCapture, humanActionLink } from './iam-human-mail-capture.mjs';

const recipient = 'al-human-unit@example.test';
const issuer = 'http://127.0.0.1:18080/realms/al-human-11111111-1111-4111-8111-111111111111';
const link = issuer + '/login-actions/action-token?key=header.payload.signature&client_id=fixture';
async function smtp(port) {
  const socket = net.connect(port, '127.0.0.1'); socket.setNoDelay(true);
  let buffer = '', current = [], replies = [], waiting;
  socket.on('data', chunk => {
    buffer += chunk.toString(); let end;
    while ((end = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 2); current.push(line);
      if (/^\d{3} /.test(line)) { const result = current.join('\n'); current = [];
        if (waiting) { const resolve = waiting; waiting = null; resolve(result); } else replies.push(result); }
    }
  });
  const read = () => replies.length ? Promise.resolve(replies.shift()) : new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { waiting = null; reject(new Error('smtp_reply_timeout')); }, 2000);
    waiting = value => { clearTimeout(timeout); resolve(value); };
  });
  await read();
  return { async command(text) { socket.write(text + '\r\n'); return read(); }, close() { socket.destroy(); } };
}

test('mail capture uses only an ephemeral loopback listener and refuses unowned recipients and relay', async () => {
  for (const recipients of [[], ['real@example.com'], ['al-human-test@other.test'], ['al-human-x@example.test\r\nRCPT TO:<real@example.com>']]) {
    await assert.rejects(createHumanMailCapture(recipients), /invalid_fixture_recipients/);
  }
  const mailbox = await createHumanMailCapture([recipient]), client = await smtp(mailbox.port);
  try {
    assert.equal(mailbox.host, '127.0.0.1');
    assert.match(await client.command('EHLO fixture'), /^250-/);
    assert.match(await client.command('MAIL FROM:<fixture@example.test>'), /^250 /);
    assert.match(await client.command('RCPT TO:<real@example.com>'), /^550 /);
    assert.match(await client.command('DATA'), /^503 /);
    assert.match(await client.command(`RCPT TO:<${recipient}>`), /^250 /);
    assert.match(await client.command('DATA'), /^354 /);
    assert.match(await client.command('Subject: fixture\r\n\r\n' + link + '\r\n.'), /^250 /);
    const captured = await mailbox.waitFor(recipient);
    assert.equal(captured.index, 0); assert.deepEqual(captured.recipients, [recipient]);
    assert.equal(humanActionLink(captured.raw, issuer), link);
    assert.equal(mailbox.count(), 1);
    await assert.rejects(mailbox.waitFor('real@example.com'), /invalid_fixture_mail_query/);
  } finally { client.close(); await mailbox.close(); }
});

test('mail capture rejects oversized input and bounds total retained messages', async () => {
  const mailbox = await createHumanMailCapture([recipient]), client = await smtp(mailbox.port);
  try {
    for (let i = 0; i < 17; i++) {
      await client.command('MAIL FROM:<fixture@example.test>'); await client.command(`RCPT TO:<${recipient}>`);
      await client.command('DATA'); const reply = await client.command('Subject: fixture\r\n\r\n' + link + '\r\n.');
      assert.match(reply, i === 16 ? /^452 / : /^250 /);
    }
    assert.equal(mailbox.count(), 16);
  } finally { client.close(); await mailbox.close(); }
  const large = await createHumanMailCapture([recipient]), tooBig = await smtp(large.port);
  try {
    await tooBig.command('MAIL FROM:<fixture@example.test>'); await tooBig.command(`RCPT TO:<${recipient}>`); await tooBig.command('DATA');
    assert.match(await tooBig.command(('x'.repeat(16000) + '\r\n').repeat(17) + '.'), /^552 /);
    assert.equal(large.count(), 0);
  } finally { tooBig.close(); await large.close(); }
});

test('STARTTLS refusal fixture advertises AUTH without TLS and counts only attempted command verbs', async () => {
  await assert.rejects(createHumanMailCapture([recipient], { advertiseAuth: 'true' }), /invalid_fixture_smtp_option/);
  const mailbox = await createHumanMailCapture([recipient], { advertiseAuth: true }), client = await smtp(mailbox.port);
  try {
    const greeting = await client.command('EHLO fixture');
    assert.match(greeting, /AUTH PLAIN LOGIN/); assert.doesNotMatch(greeting, /STARTTLS/);
    assert.match(await client.command('AUTH PLAIN private-fixture-value'), /^535 /);
    const counts = mailbox.commandCounts();
    assert.deepEqual(counts, { connections: 1, greetings: 1, auth: 1, mail: 0, data: 0 });
    counts.auth = 999; assert.equal(mailbox.commandCounts().auth, 1);
    assert.equal(mailbox.count(), 0); assert(!JSON.stringify(counts).includes('private-fixture-value'));
  } finally { client.close(); await mailbox.close(); }
});

test('action links decode native MIME and accept exactly one expected issuer action without recording its value', () => {
  assert.equal(humanActionLink('Content-Transfer-Encoding: quoted-printable\r\n\r\n' + link.replace('.payload', '=2Epay=\r\nload'), issuer), link);
  assert.equal(humanActionLink('Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n' + Buffer.from(link).toString('base64') + '\r\n', issuer), link);
  assert.equal(humanActionLink(`<a href="${link.replaceAll('&', '&amp;')}">Continue</a>\r\n${link}`, issuer), link);
  for (const raw of [link.replace('127.0.0.1', 'evil.example.test'), link.replace('/action-token?', '/reset-credentials?'),
    link + '#fragment', link + '&key=second', link.replace('http:', 'https:'), link + '\r\n' + link.replace('header.', 'second.')]) {
    assert.throws(() => humanActionLink(raw, issuer), /fixture_action_link_not_unique/);
  }
  assert.throws(() => humanActionLink('x'.repeat(262145), issuer), /invalid_fixture_message/);
  assert.throws(() => humanActionLink(link, 'https://iam.example.test/realms/accesslobby-first-party'), /invalid_fixture_issuer/);
});
