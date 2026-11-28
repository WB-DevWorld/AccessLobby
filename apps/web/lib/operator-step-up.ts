import { parseAdminAccess, type AdminAccess } from './admin-model';

export const operatorStepUpError = 'operator_step_up_required';
export type AdminContext = { state: 'ready'; personId: string; access: AdminAccess } |
  { state: 'signed-out' | 'unavailable' } | { state: 'forbidden'; reason?: 'operator-step-up-required' };

async function boundedError(response: Response): Promise<unknown> {
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return null;
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > 4096) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return null; }
  finally { reader.releaseLock(); }
}

/** This is a display state. Only the API's current grants and native assurance
 * can yield ready; requesting an ACR or completing a callback cannot do so. */
export async function operatorAccessContext(personId: string, response: Response): Promise<AdminContext> {
  if (response.status === 401) return { state: 'signed-out' };
  if (response.status === 403) {
    const body = await boundedError(response);
    return typeof body === 'object' && body !== null && !Array.isArray(body) &&
      Object.hasOwn(body, 'error') && (body as { error?: unknown }).error === operatorStepUpError ?
      { state: 'forbidden', reason: 'operator-step-up-required' } : { state: 'forbidden' };
  }
  if (!response.ok) return { state: 'unavailable' };
  try {
    const access = parseAdminAccess(await response.json());
    return access ? { state: 'ready', personId, access } : { state: 'unavailable' };
  } catch { return { state: 'unavailable' }; }
}
