'use client';

import { useState } from 'react';
import { emailList, emailListLimit } from '@/lib/email-list';

/** INV-003: names the exact lines to fix before anything is sent. The server
 * checks the same rules again, also without JavaScript. */
export function EmailListField({ id }: { id: string }) {
  const [summary, setSummary] = useState('');
  return <>
    <label htmlFor={id}>Email addresses</label>
    <textarea id={id} name="emails" rows={6} required maxLength={16000} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby={`${id}-help ${id}-count`}
      placeholder={'ama@example.com\nkofi@example.com'} onInput={event => {
        const field = event.currentTarget, { emails, invalid } = emailList(field.value);
        field.setCustomValidity(invalid.length ? `Check ${invalid.slice(0, 5).map(value => `“${value.slice(0, 60)}”`).join(', ')}${invalid.length > 5 ? ` and ${invalid.length - 5} more` : ''}. Each must be one complete address.` :
          emails.length > emailListLimit ? `Enter ${emailListLimit} addresses or fewer. This list has ${emails.length}.` : '');
        setSummary(emails.length ? `${emails.length} different address${emails.length === 1 ? '' : 'es'}.` : '');
      }} />
    <p id={`${id}-help`} className="hero-note">One on each line, or separated by commas. Up to {emailListLimit} at a time, and {emailListLimit} a day.</p>
    <p id={`${id}-count`} className="hero-note" role="status">{summary}</p>
  </>;
}
