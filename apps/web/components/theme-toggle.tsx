'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'accesslobby-theme';
const CHOICES = ['system', 'light', 'dark'] as const;

type ThemeChoice = (typeof CHOICES)[number];

function isThemeChoice(value: string | null): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark';
}

function applyTheme(choice: ThemeChoice) {
  if (choice === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
}

export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>('system');

  useEffect(() => {
    // Theme presentation remains usable when optional preference storage is denied.
    const present = document.documentElement.dataset.theme;
    const chosenHere = document.documentElement.dataset.themeChoice ?? null;
    let selected: ThemeChoice = present === 'light' || present === 'dark' ? present : 'system';
    if (isThemeChoice(chosenHere)) selected = chosenHere;
    else try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (isThemeChoice(stored)) selected = stored;
    } catch { /* Keep the current document choice without persistent storage. */ }
    setChoice(selected);
    applyTheme(selected);
  }, []);

  function cycleTheme() {
    const next = CHOICES[(CHOICES.indexOf(choice) + 1) % CHOICES.length];
    setChoice(next);
    // Keep explicit system/light/dark choices across page-owned shell remounts.
    document.documentElement.dataset.themeChoice = next;
    applyTheme(next);
    try { window.localStorage.setItem(STORAGE_KEY, next); }
    catch { /* The choice still applies for this document and client navigation. */ }
  }

  const visible = choice === 'system' ? 'System' : choice === 'light' ? 'Light' : 'Dark';

  return (
    <button
      type="button"
      className="button button-secondary button-compact theme-toggle"
      onClick={cycleTheme}
      aria-label={`Color theme: ${choice}. Activate to switch theme.`}
    >
      <span aria-hidden="true">{visible}</span>
    </button>
  );
}
