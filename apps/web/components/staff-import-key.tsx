'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { beforeUpdateEvent } from '@/lib/pwa-update-policy';

const problems: Record<string, string> = {
  staff_key_limit: 'You already have the most keys you can have at once. End one you no longer use, then create a new one.',
  staff_import_unavailable: 'Staff import is switched off for this organization.',
  signed_out: 'You have been signed out, so no key was made. Sign in again, then come back here.',
  too_many_changes: 'Too many changes in a short time. Wait a minute, then try again.',
};

/** Creates a key and shows it here once. Without the page's script the same form opens a small page with the key. */
export function StaffImportKey({ action, disabled }: { action: string; disabled: boolean }) {
  const router = useRouter();
  const [state, setState] = useState<'idle' | 'busy' | 'copied' | 'copy-failed'>('idle');
  const [key, setKey] = useState(''), [problem, setProblem] = useState('');
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => { if (key) result.current?.focus(); }, [key]);
  useEffect(() => {
    // The key cannot be shown again, so leaving with it uncopied asks first, and an update waits.
    if (state !== 'busy' && (!key || state === 'copied')) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    for (const name of ['beforeunload', beforeUpdateEvent]) window.addEventListener(name, warn as EventListener);
    return () => { for (const name of ['beforeunload', beforeUpdateEvent]) window.removeEventListener(name, warn as EventListener); };
  }, [key, state]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === 'busy') return;
    setState('busy'); setProblem('');
    let code = 'action_unconfirmed';
    try {
      const response = await fetch(action, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams({ intent: 'create-key' }) });
      const value = await response.json() as { key?: unknown; error?: unknown };
      if (response.ok && typeof value.key === 'string') { setKey(value.key); code = ''; }
      else if (typeof value.error === 'string') code = value.error;
    } catch { /* Unknown result: the list of keys is the authority. */ }
    if (code) setProblem(problems[code] ?? 'We could not confirm the new key. If one appears in the list below that you did not copy, end it and create another.');
    setState('idle'); router.refresh();
  }

  if (key) return <div className="identifier-block" ref={result} tabIndex={-1} role="group" aria-label="New key">
    <div className="identifier-heading"><span>Your new key</span>
      <button className="identifier-copy" type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(key); setState('copied'); } catch { setState('copy-failed'); }
      }}>Copy key</button></div>
    <code>{key}</code>
    <p>Copy it now. This is the only time it is shown. Anyone with it can add and stop people in this organization.</p>
    <p role="status">{state === 'copied' ? 'Key copied.' : state === 'copy-failed' ? 'Copy is not available here. Select the key above and copy it.' : ''}</p>
    <button className="button button-secondary" type="button" onClick={() => { setKey(''); setState('idle'); }}>I have saved the key</button>
  </div>;
  return <form className="context-form" action={action} method="post" onSubmit={create} aria-busy={state === 'busy'}>
    <input type="hidden" name="intent" value="create-key" />
    {problem && <p className="context-alert" role="alert">{problem}</p>}
    <button className="button button-primary" type="submit" disabled={disabled}>{state === 'busy' ? 'Creating key…' : 'Create a key'}</button>
  </form>;
}
