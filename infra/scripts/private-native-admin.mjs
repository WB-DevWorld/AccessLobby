/** Consume the native response before ending the short-lived caller session. */
import assert from 'node:assert/strict';

export async function withNativeAdminSession({ open, request, close }, path, init = {}) {
  const session = await open();
  try {
    const response = await request(path, { ...init, headers: { authorization: 'Bearer ' + session.access_token,
      ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    assert(response.ok);
    if (response.status === 201 || response.status === 204) {
      await response.body?.cancel();
      return null;
    }
    // Await here: a rejected parser must reach the enclosing catch before the
    // asynchronous logout, rather than becoming an unhandled rejection.
    return await response.json();
  } finally {
    await close(session);
  }
}
