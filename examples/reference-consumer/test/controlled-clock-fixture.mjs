// Test-child clock only. This module is never loaded by the consumer itself.
if (typeof process.send !== 'function') throw new Error('Owned test child IPC required');
const wallNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => wallNow() + offset;
process.on('message', message => {
  if (message?.kind !== 'owned-clock-advance' || !Number.isSafeInteger(message.milliseconds) || message.milliseconds < 0) return;
  offset += message.milliseconds;
  process.send({ kind: 'owned-clock-advanced', requestId: message.requestId });
});
