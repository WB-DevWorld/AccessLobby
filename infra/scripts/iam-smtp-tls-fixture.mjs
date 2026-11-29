/** Owned loopback SMTP/TLS peer. No relay or retained credentials/message content. */
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import { X509Certificate, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, lstat, readdir, chmod } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const execute = promisify(execFile), host = '127.0.0.1';
const ownedAddress = value => typeof value === 'string' && /^al-smtp-[a-z0-9-]{1,90}@example\.test$/.test(value);
const limit = 262144;

async function protectedDirectory(directory) {
  assert(isAbsolute(directory)); const value = await lstat(directory);
  assert(value.isDirectory() && !value.isSymbolicLink() && (value.mode & 0o777) === 0o700);
  assert.equal(value.uid, process.getuid());
}
async function openssl(args) {
  try { await execute('openssl', args, { timeout: 15000, maxBuffer: 65536,
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8' } }); }
  catch { throw new Error('owned_smtp_certificate_command_failed'); }
}

export async function createSmtpTlsCertificates(directory) {
  await protectedDirectory(directory); assert.equal((await readdir(directory)).length, 0, 'New empty owned certificate directory required');
  const certificate = label => join(directory, label + '.pem'), key = label => join(directory, label + '.key');
  for (const label of ['trusted-ca', 'untrusted-ca']) {
    await openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '2',
      '-subj', '/CN=AccessLobby SMTP Fixture ' + label, '-keyout', key(label), '-out', certificate(label),
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
    await chmod(key(label), 0o600); await chmod(certificate(label), 0o644);
  }
  const definitions = [
    { name: 'trusted_matching_host', ca: 'trusted-ca', san: 'DNS:localhost,IP:127.0.0.1' },
    { name: 'trusted_wrong_host', ca: 'trusted-ca', san: 'DNS:wrong-host.example.test' },
    { name: 'untrusted_matching_host', ca: 'untrusted-ca', san: 'DNS:localhost,IP:127.0.0.1' },
  ];
  const cases = {};
  for (const value of definitions) {
    const csr = join(directory, value.name + '.csr'), extensions = join(directory, value.name + '.ext');
    await openssl(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-subj', '/CN=AccessLobby Owned SMTP',
      '-keyout', key(value.name), '-out', csr]);
    await chmod(key(value.name), 0o600);
    await writeFile(extensions, 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=' + value.san + '\n', { flag: 'wx', mode: 0o600 });
    await openssl(['x509', '-req', '-in', csr, '-CA', certificate(value.ca), '-CAkey', key(value.ca),
      '-set_serial', '0x' + randomBytes(16).toString('hex'), '-days', '2', '-sha256', '-extfile', extensions,
      '-out', certificate(value.name)]);
    await chmod(certificate(value.name), 0o600);
    const leaf = new X509Certificate(await readFile(certificate(value.name)));
    const issuer = new X509Certificate(await readFile(certificate(value.ca)));
    assert(issuer.ca && leaf.checkIssued(issuer) && leaf.verify(issuer.publicKey));
    assert.equal(leaf.ca, false); assert.equal(Boolean(leaf.checkIP(host)), value.name !== 'trusted_wrong_host');
    assert.equal(Boolean(leaf.checkHost('localhost')), value.name !== 'trusted_wrong_host');
    const permission = await lstat(key(value.name)); assert(permission.isFile() && !permission.isSymbolicLink());
    assert.equal(permission.mode & 0o777, 0o600);
    cases[value.name] = { key: await readFile(key(value.name)), cert: await readFile(certificate(value.name)) };
  }
  const trusted = new X509Certificate(await readFile(certificate('trusted-ca')));
  const untrusted = new X509Certificate(await readFile(certificate('untrusted-ca')));
  assert.notEqual(trusted.fingerprint256, untrusted.fingerprint256);
  return { publicCaPath: certificate('trusted-ca'), publicCa: await readFile(certificate('trusted-ca')), cases,
    facts: { trustedMatchingName: true, trustedWrongName: true, configuredDnsName: 'localhost',
      unrelatedUntrustedCa: true, privateKeysProtected: true } };
}

export async function createSmtpTlsPeer({ key, cert, recipient, username, password }) {
  assert(ownedAddress(recipient));
  assert(typeof username === 'string' && /^[a-z0-9-]{4,90}$/.test(username));
  assert(typeof password === 'string' && /^[a-f0-9]{32,128}$/.test(password));
  const context = tls.createSecureContext({ key, cert, minVersion: 'TLSv1.2' });
  const sockets = new Set(), protocols = new Set();
  const counts = { connections: 0, greetings: 0, starttls: 0, encryptedGreetings: 0,
    auth: 0, authenticationAccepted: 0, mail: 0, rcpt: 0, rejectedRecipients: 0, data: 0, messages: 0, messageBytes: 0, tlsErrors: 0 };
  const expected = [Buffer.from('\0' + username + '\0' + password), Buffer.from(username + '\0' + username + '\0' + password)];
  const server = net.createServer(raw => {
    if (counts.connections >= 8) { raw.end('421 Owned fixture capacity\r\n'); return; }
    counts.connections++; sockets.add(raw); raw.setNoDelay(true);
    let active = raw, buffer = '', greeting = false, authenticated = false, mail = false, target = false;
    let receivingData = false, authenticating = false, messageBytes = 0;
    const deadline = setTimeout(() => active.destroy(), 15000);
    raw.once('close', () => { clearTimeout(deadline); sockets.delete(raw); }); raw.on('error', () => {});
    const reply = value => active.write(value + '\r\n');
    const reject = () => active.end('552 Owned fixture bounds exceeded\r\n');
    function authenticate(value) {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length > 512) { reply('535 Refused'); return; }
      const supplied = Buffer.from(value, 'base64');
      authenticated = expected.some(value => supplied.length === value.length && timingSafeEqual(supplied, value));
      supplied.fill(0);
      if (authenticated) { counts.authenticationAccepted++; reply('235 Authenticated'); }
      else reply('535 Refused');
    }
    function onData(chunk) {
      buffer += chunk.toString('latin1');
      if (buffer.length > limit + 16384) { reject(); return; }
      let end;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (line.length > 16384) { reject(); return; }
        if (receivingData) {
          if (line === '.') {
            if (++counts.messages > 2) { reject(); return; }
            counts.messageBytes += messageBytes; receivingData = false; mail = false; target = false; messageBytes = 0;
            reply('250 Captured without retaining content');
          } else { messageBytes += Buffer.byteLength(line, 'latin1') + 2; if (messageBytes > limit) { reject(); return; } }
          continue;
        }
        if (authenticating) { authenticating = false; authenticate(line); continue; }
        const verb = line.split(' ', 1)[0].toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') {
          counts.greetings++; greeting = true;
          if (active.encrypted) { counts.encryptedGreetings++; protocols.add(active.getProtocol()); }
          reply('250-AccessLobby owned SMTP\r\n' + (!active.encrypted ? '250-STARTTLS\r\n' : '') + '250-AUTH PLAIN\r\n250 SIZE 262144');
        } else if (verb === 'STARTTLS') {
          counts.starttls++;
          if (active.encrypted || !greeting || buffer.length) { active.end('503 Invalid TLS sequence\r\n'); return; }
          active.removeListener('data', onData); reply('220 Begin TLS');
          const secure = new tls.TLSSocket(raw, { isServer: true, secureContext: context, minVersion: 'TLSv1.2' });
          sockets.add(secure); secure.on('error', () => { counts.tlsErrors++; });
          secure.once('close', () => sockets.delete(secure));
          active = secure; buffer = ''; greeting = false; authenticated = false; mail = false; target = false;
          active.on('data', onData); return;
        } else if (verb === 'AUTH') {
          counts.auth++;
          if (!active.encrypted || !greeting) { reply('530 STARTTLS required'); continue; }
          const match = /^AUTH PLAIN(?: ([A-Za-z0-9+/]*={0,2}))?$/i.exec(line);
          if (!match) { reply('504 PLAIN only'); continue; }
          if (match[1]) authenticate(match[1]); else { authenticating = true; reply('334 '); }
        } else if (verb === 'MAIL') {
          counts.mail++;
          if (!authenticated || !/^MAIL FROM:<al-smtp-fixture@example\.test>(?: SIZE=\d+)?$/i.test(line)) { reply('530 Owned authenticated sender required'); continue; }
          mail = true; target = false; reply('250 OK');
        } else if (verb === 'RCPT') {
          counts.rcpt++; const address = /^RCPT TO:<([^<>]+)>$/i.exec(line)?.[1];
          if (!authenticated || !mail || address !== recipient) { counts.rejectedRecipients++; reply('550 Owned recipient required'); }
          else { target = true; reply('250 OK'); }
        } else if (verb === 'DATA') {
          counts.data++;
          if (!authenticated || !mail || !target) reply('503 Owned recipient required');
          else { receivingData = true; messageBytes = 0; reply('354 End with dot'); }
        } else if (verb === 'RSET') { receivingData = false; mail = false; target = false; reply('250 OK'); }
        else if (verb === 'NOOP') reply('250 OK');
        else if (verb === 'QUIT') { active.end('221 Bye\r\n'); return; }
        else reply('502 Unsupported');
      }
    }
    raw.on('data', onData); reply('220 AccessLobby owned SMTP');
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, host, done); });
  return { host: 'localhost', port: server.address().port, snapshot: () => ({ ...counts, tlsProtocols: [...protocols].filter(value => ['TLSv1.2', 'TLSv1.3'].includes(value)).sort() }),
    async close() { for (const socket of sockets) socket.destroy(); await new Promise(done => server.close(done)); for (const value of expected) value.fill(0); } };
}

export function assertSmtpTlsCase(kind, status, peer) {
  assert(['trusted_matching_host', 'trusted_wrong_host', 'untrusted_matching_host'].includes(kind));
  assert(peer.connections >= 1 && peer.greetings >= 1 && peer.starttls === 1, 'Native sender must attempt STARTTLS at the owned peer');
  if (kind === 'trusted_matching_host') {
    assert.equal(status, 204); assert.equal(peer.authenticationAccepted, 1); assert.equal(peer.messages, 1);
    assert(peer.encryptedGreetings >= 1 && peer.auth >= 1 && peer.mail === 1 && peer.rcpt === 1 && peer.data === 1);
    assert(peer.messageBytes > 0 && peer.messageBytes <= limit); assert.equal(peer.rejectedRecipients, 0);
    assert(peer.tlsProtocols.length === 1 && ['TLSv1.2', 'TLSv1.3'].includes(peer.tlsProtocols[0]));
  } else {
    assert.equal(status, 500); assert.equal(peer.auth, 0); assert.equal(peer.authenticationAccepted, 0);
    assert.equal(peer.mail, 0); assert.equal(peer.rcpt, 0); assert.equal(peer.data, 0);
    assert.equal(peer.messages, 0); assert.equal(peer.messageBytes, 0);
  }
}
