'use client';

import { useEffect, useState } from 'react';

const dateTimeFields: Intl.DateTimeFormatOptions = {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
};
const dateFields: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', timeZoneName: 'short' };

/** Server-readable fallback: the instant in UTC, labelled. */
export function formatUtc(value: string, dateOnly = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('en-GB', { ...(dateOnly ? dateFields : dateTimeFields), timeZone: 'UTC' });
}

/**
 * Shows an instant in the viewer's own time zone. The server cannot know that
 * zone, so the first render (and any page without JavaScript) shows UTC with
 * its label; after hydration the browser's zone and locale replace it. The UTC
 * value stays in the title and the machine-readable dateTime attribute.
 */
export function LocalTime({ value, dateOnly = false }: { value: string; dateOnly?: boolean }) {
  const utc = formatUtc(value, dateOnly);
  const [text, setText] = useState(utc);
  useEffect(() => {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) setText(date.toLocaleString(undefined, dateOnly ? dateFields : dateTimeFields));
  }, [value, dateOnly]);
  return <time dateTime={value} title={utc}>{text}</time>;
}
