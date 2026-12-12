import { readErrorCode } from './sign-in-failures.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `status` is 403 (denied) or 503 (not confirmed). `httpStatus` and `code`
 * keep the API's actual reply, when there was one, for callback classification. */
export class AppEntryError extends Error {
  constructor(status, { httpStatus, code } = {}) {
    super(status === 403 ? 'Application entry denied' : 'Application entry unavailable');
    this.status = status;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
    if (code !== undefined) this.code = code;
  }
}

export async function loadAppEntry(api, session, clientId, fetcher = fetch, { requestId } = {}) {
  if (!session.accessToken) throw new AppEntryError(503);
  let response, result;
  try {
    response = await fetcher(`${api}/v1/application-entry`, {
      redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${session.accessToken}`, ...(requestId ? { 'x-request-id': requestId } : {}) },
    });
    if (!response.ok) {
      const detail = { httpStatus: response.status, code: typeof response.text === 'function' ? await readErrorCode(response) : undefined };
      throw new AppEntryError(response.status === 403 ? 403 : 503, detail);
    }
    result = await response.json();
  } catch (error) { throw error instanceof AppEntryError ? error : new AppEntryError(503); }
  if (result.contract !== 'accesslobby.app-entry.v0.1' || result.clientId !== clientId ||
      result.admitted !== true || !uuid.test(result.applicationId)) throw new AppEntryError(503);
  return result.applicationId;
}
