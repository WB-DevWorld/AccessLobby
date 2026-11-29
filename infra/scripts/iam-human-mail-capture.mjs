/** Disposable loopback SMTP capture. No relay, external recipient, disk message, or public listener. */
import net from 'node:net';

const MAX_MESSAGE = 262144;
const MAX_MESSAGES = 16;
const address = value => typeof value === 'string' && /^al-human-[a-z0-9-]{1,90}@example\.test$/.test(value);

export async function createHumanMailCapture(recipients, { advertiseAuth = false } = {}) {
  if (!Array.isArray(recipients) || recipients.length < 1 || recipients.length > 4 || !recipients.every(address)) {
    throw new Error('invalid_fixture_recipients');
  }
  if (typeof advertiseAuth !== 'boolean') throw new Error('invalid_fixture_smtp_option');
  const allowed = new Set(recipients), messages = [], sockets = new Set();
  const commands = { connections: 0, greetings: 0, auth: 0, mail: 0, data: 0 };
  const server = net.createServer(socket => {
    if (sockets.size >= 8) { socket.end('421 Fixture capacity\r\n'); return; }
    sockets.add(socket); commands.connections++; socket.setNoDelay(true);
    const deadline = setTimeout(() => socket.destroy(), 15000);
    socket.on('close', () => { sockets.delete(socket); clearTimeout(deadline); });
    socket.on('error', () => {}); socket.setTimeout(15000, () => socket.destroy());
    let buffer = '', body = '', data = false, mail = false, targets = [];
    const reply = value => socket.write(value + '\r\n');
    reply('220 AccessLobby disposable SMTP');
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      if (buffer.length > MAX_MESSAGE + 16384) { socket.end('552 Fixture message too large\r\n'); return; }
      let end;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (line.length > 16384) { socket.end('552 Fixture line too long\r\n'); return; }
        if (data) {
          if (line === '.') {
            data = false;
            if (messages.length >= MAX_MESSAGES) { reply('452 Fixture capacity'); continue; }
            messages.push({ index: messages.length, recipients: [...targets], raw: body });
            body = ''; mail = false; targets = []; reply('250 Captured locally');
          } else {
            body += (line.startsWith('..') ? line.slice(1) : line) + '\r\n';
            if (body.length > MAX_MESSAGE) { socket.end('552 Fixture message too large\r\n'); return; }
          }
          continue;
        }
        const command = line.split(' ', 1)[0].toUpperCase();
        if (command === 'EHLO' || command === 'HELO') {
          commands.greetings++; reply('250-AccessLobby fixture\r\n' + (advertiseAuth ? '250-AUTH PLAIN LOGIN\r\n' : '') + '250 SIZE 262144');
        } else if (command === 'AUTH') {
          // Count only the verb, never retain or accept authentication data.
          commands.auth++; reply('535 Fixture refuses authentication');
        } else if (/^MAIL FROM:<[^<>\r\n]+>(?: SIZE=\d+)?$/i.test(line)) { commands.mail++; mail = true; targets = []; reply('250 OK'); }
        else if (command === 'RCPT') {
          const recipient = /^RCPT TO:<([^<>]+)>$/i.exec(line)?.[1];
          if (!mail || !allowed.has(recipient)) reply('550 Owned fixture recipient required');
          else { if (!targets.includes(recipient)) targets.push(recipient); reply('250 OK'); }
        } else if (command === 'DATA') {
          commands.data++;
          if (!mail || targets.length === 0) reply('503 Fixture recipient required');
          else { data = true; body = ''; reply('354 End with a dot'); }
        } else if (command === 'RSET') { mail = false; targets = []; body = ''; data = false; reply('250 OK'); }
        else if (command === 'NOOP') reply('250 OK');
        else if (command === 'QUIT') { socket.end('221 Bye\r\n'); return; }
        else reply('502 Unsupported fixture command');
      }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    host: '127.0.0.1', port: server.address().port,
    count: () => messages.length,
    commandCounts: () => ({ ...commands }),
    async waitFor(recipient, after = 0, timeoutMs = 10000) {
      if (!allowed.has(recipient) || !Number.isSafeInteger(after) || after < 0) throw new Error('invalid_fixture_mail_query');
      const until = Date.now() + Math.min(timeoutMs, 10000);
      do {
        const found = messages.find(message => message.index >= after && message.recipients.includes(recipient));
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 25));
      } while (Date.now() < until);
      throw new Error('fixture_mail_not_received');
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve)); messages.length = 0;
    },
  };
}

/** Return only the expected engine action URL; callers must never print or retain it. */
export function humanActionLink(raw, issuer) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'latin1') > MAX_MESSAGE) throw new Error('invalid_fixture_message');
  const base = new URL(issuer);
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.search || base.hash || base.username || base.password ||
      !/^\/realms\/al-human-[a-f0-9-]{36}$/.test(base.pathname)) throw new Error('invalid_fixture_issuer');
  const variants = [raw, raw.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))];
  for (const match of raw.matchAll(/Content-Transfer-Encoding:\s*base64[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+)/gi)) {
    variants.push(Buffer.from(match[1], 'base64').toString('utf8'));
  }
  const links = new Set();
  for (const text of variants) for (const match of text.replaceAll('&amp;', '&').matchAll(/https?:\/\/[^\s<>"']+/g)) {
    let url;
    try { url = new URL(match[0]); } catch { continue; }
    if (url.origin === base.origin && url.pathname === `${base.pathname}/login-actions/action-token` &&
        !url.username && !url.password && !url.hash && url.searchParams.getAll('key').length === 1 &&
        /^[A-Za-z0-9._-]+$/.test(url.searchParams.get('key') ?? '')) links.add(url.href);
  }
  if (links.size !== 1) throw new Error('fixture_action_link_not_unique');
  return [...links][0];
}
