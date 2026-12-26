import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const account = readFileSync(new URL('../app/account/page.tsx', import.meta.url), 'utf8');
const identity = readFileSync(new URL('../app/identity/page.tsx', import.meta.url), 'utf8');
const help = readFileSync(new URL('../app/help/page.tsx', import.meta.url), 'utf8');
const signOut = readFileSync(new URL('../components/sign-out-choices.tsx', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../components/app-shell.tsx', import.meta.url), 'utf8');

test('home greets the person first and never interrupts a day-old account (REG-002)', () => {
  assert.ok(account.indexOf('Hello, ${name}') < account.indexOf('<AvailableApps') && account.indexOf('<AvailableApps') < account.indexOf('<CopyIdentifier'));
  assert.match(readFileSync(new URL('../components/two-step-prompt.tsx', import.meta.url), 'utf8'), /person\.newAccount\) return null/);
});

test('stable AccessLobby ID remains visible to its owner', () => {
  assert.match(account, /label="AccessLobby ID"/);
  assert.match(identity, /label="AccessLobby ID"/);
  assert.match(account, /CopyIdentifier/);
  assert.match(identity, /CopyIdentifier/);
  assert.doesNotMatch(identity, /Account ID available/);
});

test('identity and app-local account boundaries remain explicit', () => {
  assert.match(help, /Each app keeps its own local account, data and permissions/);
  assert.match(help, /Matching email addresses alone cannot link or merge/);
  assert.match(identity, /Apps keep their own accounts/);
  assert.match(shell, /label: 'Identity'/);
  assert.match(shell, /label: 'Apps', href: '\/apps'/);
  assert.match(shell, /AccessLobby Identity/);
});

test('owner-selected logout choices remain visible without overclaiming', () => {
  assert.match(signOut, />Sign out of this app</);
  assert.match(signOut, />Sign out of AccessLobby and supported apps</);
  assert.match(signOut, /Connected apps may take time to sign out/);
  assert.match(signOut, /This does not sign you out on every device/);
});

test('identity page lists every account setting with where it is managed or that it is missing', () => {
  assert.match(identity, /id="account-settings"/);
  for (const label of ['Name and email', 'Password', 'Two-step sign-in and passkeys', 'Signed-in devices', 'Download my data', 'Delete my AccessLobby account'])
    assert.ok(identity.includes(`label="${label}"`) || identity.includes(`<h3>${label}</h3>`), label);
  assert.match(identity, /signInServiceAccountUrl\(\)/);
  assert.match(readFileSync(new URL('../lib/sign-in-settings.ts', import.meta.url), 'utf8'), /\/account\/`/);
  assert.match(identity, /Keep me signed in on this device for 30 days/);
  assert.match(identity, /To undo it on this device:/);
  assert.doesNotMatch(identity, /Not available yet/);
  assert.match(identity, /href="\/identity\/export" download/);
  assert.doesNotMatch(identity, /Profile editing and identity-check results are unavailable here/);
});
