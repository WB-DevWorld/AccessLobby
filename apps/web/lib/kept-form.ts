/** JRN-001. A sign-in on this website lasts 15 minutes, so a form can be sent
 * after it ended. The server refuses it and never repeats it. This keeps what
 * the person typed in their own tab, so that after signing in they can check it
 * and send it again themselves. Never a password, a code, a file or an operator form. */
const storageKey = 'accesslobby-kept-form', keptMinutes = 30;
const typed = ['text', 'email', 'url', 'search', 'tel', 'number', 'date', 'checkbox', 'radio'];
type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export type KeptForm = { person: string; path: string; action: string; names: string; hidden: string; at: number; refused: boolean; updated?: boolean; values: (string | boolean)[] };

// The person whose page this is, once the page has said so. Without it nothing is kept or put back.
let person: string | null = null;

const allFields = (form: HTMLFormElement) => Array.from(form.elements).filter((field): field is Field => 'name' in field && 'value' in field && !(field instanceof HTMLButtonElement) && (field as Field).name !== '');
const ticked = (field: Field): field is HTMLInputElement => field.type === 'checkbox' || field.type === 'radio';
/** Only what a person types or chooses. A required tick is a promise, so it is always given again. */
const keepable = (field: Field) => (field instanceof HTMLInputElement ? typed.includes(field.type) : true) &&
  !(ticked(field) && field.required) && !/one-time-code|password/.test(field.autocomplete);
const describe = (form: HTMLFormElement) => {
  const fields = allFields(form), hidden = fields.filter(field => field.type === 'hidden');
  return { action: form.getAttribute('action') ?? '', names: fields.map(field => `${field.type}:${field.name}`).join(),
    // Forms that share an address say what they do in a hidden field.
    hidden: JSON.stringify(hidden.filter(field => /^(intent|action|.*id)$/i.test(field.name)).map(field => field.value)) };
};

function read(): KeptForm | null {
  try { return JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as KeptForm | null; } catch { return null; }
}
const write = (kept: KeptForm) => { try { sessionStorage.setItem(storageKey, JSON.stringify(kept)); } catch { /* The person types it again, as before. */ } };
const forget = () => { try { sessionStorage.removeItem(storageKey); } catch { /* Nothing was kept. */ } };

export const keepsForms = (path: string) => path !== '/admin' && !path.startsWith('/admin/');
export const stillKept = (kept: KeptForm, now: { person: string; path: string; time: number }) =>
  kept.refused && kept.person === now.person && kept.path === now.path && now.time - kept.at < keptMinutes * 60_000;

/** Called as a form is sent. */
export function keepForm(form: HTMLFormElement) {
  forget();
  if (!person || form.method !== 'post' || !keepsForms(location.pathname)) return;
  const fields = allFields(form).filter(keepable);
  if (!fields.some(field => ticked(field) || field.value)) return;
  write({ person, path: location.pathname, ...describe(form), at: Date.now(), refused: false,
    values: fields.map(field => ticked(field) ? field.checked : field.value) });
}

/** UPD-001. Called just before this page reloads for a new release. True only when nothing typed would be lost. */
export function keepFormForUpdate(form: HTMLFormElement): boolean {
  const lost = Array.from(form.elements).some(field => {
    if (field instanceof HTMLTextAreaElement) return !(field.name && keepable(field)) && field.value !== field.defaultValue;
    if (!(field instanceof HTMLInputElement) || field.type === 'hidden' || (field.name && keepable(field))) return false;
    return field.checked !== field.defaultChecked || (!/^(checkbox|radio)$/.test(field.type) && field.value !== field.defaultValue);
  });
  if (lost) return false;
  keepForm(form);
  const kept = read();
  if (!kept) return false;
  write({ ...kept, refused: true, updated: true });
  return read()?.updated === true;
}

/** Called by the page that says a change was not saved. */
export function keptFormRefused() {
  const kept = read();
  if (kept) write({ ...kept, refused: true });
}

export function keepFormsFor(handle: string) {
  person = handle;
  dispatchEvent(new Event(storageKey));
}
export function onKeptPerson(work: () => void) {
  addEventListener(storageKey, work);
  return () => removeEventListener(storageKey, work);
}

/** Puts the values back into this form when it is the one that was refused, or open during an update.
 * `changed`: the new release asks for other things here, so the values no longer fit. */
export function putBack(form: HTMLFormElement): 'refused' | 'updated' | 'changed' | null {
  const kept = person ? read() : null;
  if (!kept || !person) return null;
  if (!stillKept(kept, { person, path: location.pathname, time: Date.now() })) { forget(); return null; }
  const own = describe(form), fields = allFields(form).filter(keepable);
  if (own.action !== kept.action || own.hidden !== kept.hidden) return null;
  const same = own.names === kept.names && fields.length === kept.values.length;
  if (!same && !kept.updated) return null;
  forget();
  if (!same) return 'changed';
  fields.forEach((field, index) => {
    const value = kept.values[index];
    if (ticked(field)) { if (field.checked !== value) field.click(); return; }
    if (typeof value !== 'string' || field.value === value) return;
    // React only notices a value that is set the way the browser sets it.
    const type = field instanceof HTMLSelectElement ? HTMLSelectElement : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(type.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
  const disclosure = form.closest('details');
  if (disclosure) disclosure.open = true;
  return kept.updated ? 'updated' : 'refused';
}
