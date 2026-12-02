import { jwtVerify } from 'jose';

export const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const maxLogoutAgeSeconds = 300;
const clockToleranceSeconds = 5;

/** Validate the issuer's logout token before deleting any local sessions. */
export async function verifyLogoutToken(token, keys, issuer, clientId) {
  const { payload } = await jwtVerify(token, keys, {
    issuer, audience: clientId, algorithms: ['RS256'], clockTolerance: clockToleranceSeconds,
    maxTokenAge: maxLogoutAgeSeconds
  });
  if (!payload.events || typeof payload.events !== 'object' ||
      !Object.hasOwn(payload.events, BACKCHANNEL_EVENT) ||
      payload.events[BACKCHANNEL_EVENT] === null ||
      typeof payload.events[BACKCHANNEL_EVENT] !== 'object' ||
      Array.isArray(payload.events[BACKCHANNEL_EVENT]) ||
      Object.keys(payload.events[BACKCHANNEL_EVENT]).length !== 0 ||
      Object.keys(payload.events).length !== 1 ||
      typeof payload.jti !== 'string' || !payload.jti ||
      typeof payload.iat !== 'number' ||
      ('nonce' in payload) ||
      (!payload.sid && !payload.sub) ||
      (payload.sid !== undefined && (typeof payload.sid !== 'string' || !payload.sid)) ||
      (payload.sub !== undefined && (typeof payload.sub !== 'string' || !payload.sub))) {
    throw new Error('Invalid backchannel logout token');
  }
  // Verification uses whole seconds and accepts clock skew. Keep the event
  // until every instant at which that same signed token could still pass.
  const replayUntil = (Math.floor(payload.iat + maxLogoutAgeSeconds + clockToleranceSeconds) + 1) * 1000;
  return { sid: payload.sid, sub: payload.sub, jti: payload.jti, replayUntil };
}

// When both claims are present, both must match the local session.
export const matchesLogout = (session, logout) =>
  (!logout.sid || session.sid === logout.sid) && (!logout.sub || session.subject === logout.sub);

export function removeSessions(sessions, logout) {
  for (const [id, session] of sessions) {
    if (matchesLogout(session, logout)) sessions.delete(id);
  }
}
